import {
  createFirmwareUpdate,
  expireFirmwareUpdates,
  failFirmwareUpdate,
  getFirmwareDownload,
  getFirmwareUpdates,
  readFirmwareInfo,
  supportsRemoteUpdate,
} from '../../services/firmwareService.js';
import { publishMachineCommand } from '../../services/mqttService.js';
import { getLatestTelemetry } from '../../services/telemetryService.js';
import { success } from '../../utils/apiResponse.js';
import { logFirmwareUpdateStarted } from '../../utils/audit-log.js';
import { createError } from '../../utils/errors.js';
import { findMachineByUuid } from '../admin-machines/machineController.js';

async function currentVersion(machine) {
  const telemetry = await getLatestTelemetry(machine.id).catch(() => null);
  return telemetry?.firmwareVersion ?? machine.firmwareVersion ?? null;
}

export async function listFirmwareUpdates(req, res, next) {
  try {
    const machine = await findMachineByUuid(req.params.uuid);
    const version = await currentVersion(machine);
    return success(res, {
      machine_number: machine.id,
      current_version: version,
      remote_update_supported: supportsRemoteUpdate(version),
      updates: await getFirmwareUpdates(machine.id),
    });
  } catch (err) {
    next(err);
  }
}

/** body คือไฟล์ .bin ลายเซ็นทำในเบราว์เซอร์ของแอดมิน เซิร์ฟเวอร์ไม่มีกุญแจเซ็น ตู้เป็นผู้ตรวจ */
export async function startFirmwareUpdate(req, res, next) {
  try {
    const machine = await findMachineByUuid(req.params.uuid);
    const signature = req.get('x-firmware-signature') ?? '';
    if (!/^[0-9a-f]{128}$/.test(signature)) {
      throw createError('Firmware signature is missing or invalid', 400, 'VALIDATION_ERROR');
    }
    const { machineId, version } = readFirmwareInfo(req.body);
    if (machineId !== machine.id) {
      throw createError(`This file is for machine ${machineId}, not ${machine.id}`, 409, 'FIRMWARE_WRONG_MACHINE');
    }
    if (machine.connectionStatus !== 'ONLINE') throw createError('Machine is offline', 409, 'MACHINE_OFFLINE');
    if (!supportsRemoteUpdate(await currentVersion(machine))) {
      throw createError('Install firmware 2.1.0 or later by cable first', 409, 'FIRMWARE_TOO_OLD');
    }

    await expireFirmwareUpdates();
    const { commandId, token } = await createFirmwareUpdate(machine.id, req.body, version);
    try {
      await publishMachineCommand(machine.id, {
        action: 'update_firmware',
        commandId,
        url: `https://${req.get('host')}/api/device/firmware/${commandId}`,
        token,
        version,
        size: req.body.length,
        signature,
      }, { triggered_by: 'admin', admin_id: req.user.id });
    } catch (err) {
      // ปิดรายการเสมอ ถ้าคำสั่งไปถึงตู้ทีหลัง ตู้จะดาวน์โหลดไม่ได้
      await failFirmwareUpdate(commandId, 'The command was not delivered');
      throw createError(err.message, err.statusCode ?? 502, 'FIRMWARE_COMMAND_FAILED');
    }

    await logFirmwareUpdateStarted({
      userId: req.user.id, machineId: machine.id, version, commandId, ipAddress: req.ip, userAgent: req.get('user-agent'),
    });
    return success(res, { status: 'SENT', version }, 202);
  } catch (err) {
    next(err);
  }
}

export async function downloadFirmware(req, res, next) {
  try {
    const token = /^Bearer (\S{1,100})$/.exec(req.get('authorization') ?? '')?.[1] ?? '';
    const content = await getFirmwareDownload(req.params.commandId, token);
    // no-transform: ตู้ต้องได้ Content-Length ตรงกับขนาดไฟล์
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store, no-transform' });
    return res.send(content);
  } catch (err) {
    next(err);
  }
}

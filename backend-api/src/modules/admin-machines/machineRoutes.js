import express, { Router } from 'express';
import { listFirmwareUpdates, startFirmwareUpdate } from '../firmware/firmwareController.js';
import { MAX_FIRMWARE_BYTES } from '../../services/firmwareService.js';
import {
  createMachine,
  deleteMachine,
  getMachine,
  getMachineMetricsHistory,
  getMachineQr,
  listMachines,
  restoreMachine,
  searchProducts,
  updateMachine,
  updateMachineSlot,
  updateMachineSlotStatus,
} from './machineController.js';

const router = Router();

router.get('/products', searchProducts);

router.get('/machines', listMachines);
router.post('/machines', createMachine);
router.get('/machines/:uuid', getMachine);
router.get('/machines/:uuid/qr', getMachineQr);
router.get('/machines/:uuid/metrics', getMachineMetricsHistory);
router.get('/machines/:uuid/firmware', listFirmwareUpdates);
router.post('/machines/:uuid/firmware', express.raw({ type: 'application/octet-stream', limit: MAX_FIRMWARE_BYTES }), startFirmwareUpdate);
router.patch('/machines/:uuid', updateMachine);
router.delete('/machines/:uuid', deleteMachine);
router.post('/machines/:uuid/restore', restoreMachine);
router.patch('/machines/:uuid/slots/:slotNumber/status', updateMachineSlotStatus);
router.patch('/machines/:uuid/slots/:slotNumber', updateMachineSlot);
router.put('/machines/:uuid/slots/:slotNumber', updateMachineSlot);

export default router;

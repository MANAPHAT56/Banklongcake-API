import QRCode from 'qrcode';
import { getMachineOrderUrl } from '../config/orders.js';

const options = { errorCorrectionLevel: 'M', margin: 4 };

export const qrPng = (text, width) => QRCode.toDataURL(text, { ...options, width });

export async function buildMachineQr(machineUuid) {
  const url = getMachineOrderUrl(machineUuid);
  const [image_png, image_svg] = await Promise.all([
    qrPng(url, 1024),
    QRCode.toString(url, { ...options, type: 'svg' }),
  ]);
  return { url, image_png, image_svg };
}

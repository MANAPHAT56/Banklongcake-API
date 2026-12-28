import { Router } from 'express';
import { downloadFirmware } from './firmwareController.js';

const router = Router();

// ตู้ดาวน์โหลดด้วย token ของคำสั่งนั้นที่ส่งไปทาง MQTT ไม่ได้ใช้ cookie ของแอดมิน
router.get('/:commandId', downloadFirmware);

export default router;

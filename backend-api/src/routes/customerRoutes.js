import { Router } from 'express';
import {
  cancelCurrentOrder, getCurrentOrder, getMachine, listMachines, mockPayCurrentOrder, postOrder,
} from '../controllers/customerController.js';
import { orderRateLimit } from '../middleware/orderRateLimit.js';

const router = Router();

// เปิดสาธารณะ: หน้าเว็บจาก QR และเว็บค้นหาตู้
router.get('/machines', listMachines);
router.get('/machines/:machineRef', getMachine);
router.get('/machines/:machineRef/slots', getMachine); // ชื่อเดิมที่เว็บค้นหาตู้ใช้อยู่
router.post('/machines/:machineRef/orders', orderRateLimit, postOrder);

// ใช้ token ของรายการใน Authorization: Bearer
router.get('/orders/current', getCurrentOrder);
router.post('/orders/current/cancel', cancelCurrentOrder);
router.post('/orders/current/mock-pay', mockPayCurrentOrder);

export default router;

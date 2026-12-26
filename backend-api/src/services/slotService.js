import { prisma } from '../lib/prisma.js';
import { formatMachineCustomerSlots } from '../utils/resolveMachine.js';
import { buildPublicImageUrl } from '../utils/imageUrl.js';
import { getReservedBySlot } from './orderService.js';

const SLOT_COUNT = 12;

function formatProduct(product) {
  // กรองสินค้าที่ถูก soft delete ออก → แสดงเป็น null (slot ว่าง)
  if (!product || product.isDeleted) {
    return null;
  }

  return {
    id:          product.id,
    name:        product.name,
    price:       Number(product.price),
    image_url:   buildPublicImageUrl(product.imageUrl),
    description: product.description,
  };
}

function formatSlot(slot, reserved = 0) {
  return {
    id:             slot.id,
    slot_number:    slot.slotNumber,
    // จำนวนที่ลูกค้าคนนี้ซื้อได้จริง ไม่นับชิ้นที่คนอื่นกำลังชำระเงิน
    stock_quantity: Math.max(0, slot.stockQuantity - reserved),
    status:         slot.status,
    product:        formatProduct(slot.product),
  };
}

/** ข้อมูลตู้และช่องสำหรับลูกค้า */
export async function getCustomerMachine(machineId) {
  const machine = await prisma.machine.findUnique({
    where: { id: machineId },
    select: {
      id:               true,
      uuid:             true,
      name:             true,
      location:         true,
      status:           true,
      connectionStatus: true,
    },
  });

  if (!machine) {
    const err = new Error(`Machine with id ${machineId} not found`);
    err.statusCode = 404;
    err.code = 'MACHINE_NOT_FOUND';
    throw err;
  }

  const slots = await prisma.slot.findMany({
    where:   { machineId },
    include: { product: true },
    orderBy: { slotNumber: 'asc' },
  });

  const reserved = await getReservedBySlot(machineId);
  const slotMap = new Map(slots.map((slot) => [slot.slotNumber, slot]));

  const normalizedSlots = Array.from({ length: SLOT_COUNT }, (_, index) => {
    const slotNumber = index + 1;
    const existing = slotMap.get(slotNumber);

    if (existing) {
      return formatSlot(existing, reserved.get(slotNumber));
    }

    return {
      id:             null,
      slot_number:    slotNumber,
      stock_quantity: 0,
      status:         null,
      product:        null,
    };
  });

  return {
    machine: formatMachineCustomerSlots(machine),
    slots: normalizedSlots,
  };
}


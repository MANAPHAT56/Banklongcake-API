const isDeadlock = (err) =>
  err.code === 'P2034' || err.code === 'TRANSACTION_CONFLICT' || (err.code === 'P2010' && ['1213', '1205'].includes(String(err.meta?.code)));

/** การสั่งซื้อและ webhook ล็อกแถวร่วมกัน MySQL อาจเลือกให้ฝั่งหนึ่งเริ่มใหม่ ซึ่งยังไม่มีอะไรถูกบันทึก */
export async function retryOnDeadlock(run, attempts = 4) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      if (!isDeadlock(err) || attempt >= attempts) throw err;
      await new Promise((resolve) => { setTimeout(resolve, attempt * 30 + Math.random() * 40); });
    }
  }
}

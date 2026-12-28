import { createRequire } from 'node:module';
import net from 'node:net';

const mqttPacket = createRequire(createRequire(import.meta.url).resolve('mqtt'))('mqtt-packet');

// broker จำลอง: เก็บคำสั่งที่ได้รับ และเลือกได้ว่าจะยืนยัน เงียบ หรือตัดสาย
export const broker = { port: 0, server: null, sockets: new Set(), commands: [], connections: 0, onPublish: 'ack' };

function handleSocket(socket) {
  broker.sockets.add(socket);
  const send = (packet) => socket.write(mqttPacket.generate(packet));
  const parser = mqttPacket.parser();
  parser.on('packet', (packet) => {
    if (packet.cmd === 'connect') { broker.connections += 1; send({ cmd: 'connack', returnCode: 0, sessionPresent: false }); }
    if (packet.cmd === 'subscribe') send({ cmd: 'suback', messageId: packet.messageId, granted: [1] });
    if (packet.cmd === 'unsubscribe') send({ cmd: 'unsuback', messageId: packet.messageId });
    if (packet.cmd === 'publish') {
      broker.commands.push(JSON.parse(packet.payload.toString()));
      if (broker.onPublish === 'ack') send({ cmd: 'puback', messageId: packet.messageId });
      if (broker.onPublish === 'drop') socket.destroy();
    }
  });
  socket.on('data', (chunk) => parser.parse(chunk));
  socket.on('error', () => {});
  socket.on('close', () => broker.sockets.delete(socket));
}

export async function startBroker() {
  broker.server = net.createServer(handleSocket);
  await new Promise((resolve) => { broker.server.listen(broker.port, '127.0.0.1', resolve); });
  broker.port = broker.server.address().port;
}

export async function stopBroker() {
  const closed = new Promise((resolve) => { broker.server.close(resolve); });
  for (const socket of broker.sockets) socket.destroy();
  await closed;
}

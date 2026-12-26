// A TCP relay that adds a delay each way, to stand in for a database in another region.
import net from 'node:net';
export function slowLink(port, to, delay) {
  const later = (from, dest) => {
    from.on('data', (d) => setTimeout(() => dest.writable && dest.write(d), delay));
    from.on('close', () => setTimeout(() => dest.destroy(), delay));
    from.on('error', () => {});
  };
  const server = net.createServer((a) => { const b = net.connect(to.port, to.host); later(a, b); later(b, a); });
  return new Promise((r) => { server.listen(port, () => r(server)); });
}

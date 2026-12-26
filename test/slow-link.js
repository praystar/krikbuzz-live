// A TCP relay that stands in for a database in another region: a delay each way, and a slow start for
// each new connection, as encrypted ones have.
import net from 'node:net';
export function slowLink(port, to, delay, opening) {
  const later = (from, dest) => {
    from.on('data', (d) => setTimeout(() => dest.writable && dest.write(d), delay));
    from.on('close', () => setTimeout(() => dest.destroy(), delay));
    from.on('error', () => {});
  };
  const server = net.createServer((a) => {
    a.on('error', () => {});
    setTimeout(() => { const b = net.connect(to.port, to.host); later(a, b); later(b, a); }, opening);
  });
  return new Promise((r) => { server.listen(port, () => r(server)); });
}

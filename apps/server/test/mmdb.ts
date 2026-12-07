// Writes tiny MaxMind-format databases (.mmdb) for tests: an IPv6 search
// tree with 24-bit records, a data section and the metadata. Only what the
// tests need: maps, strings, unsigned integers, doubles and arrays.

type Value = string | number | Value[] | { [key: string]: Value };

function control(type: number, size: number): Buffer {
  const ext = type > 7;
  const head = (ext ? 0 : type) << 5;
  let sizeBytes: number[] = [];
  let low = size;
  if (size >= 65_821)
    [low, sizeBytes] = [31, [(size - 65_821) >> 16, ((size - 65_821) >> 8) & 0xff, (size - 65_821) & 0xff]];
  else if (size >= 285) [low, sizeBytes] = [30, [(size - 285) >> 8, (size - 285) & 0xff]];
  else if (size >= 29) [low, sizeBytes] = [29, [size - 29]];
  return Buffer.from([head | low, ...(ext ? [type - 7] : []), ...sizeBytes]);
}

function uint(n: number): Buffer {
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  return Buffer.from(bytes);
}

export function encode(v: Value): Buffer {
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return Buffer.concat([control(2, b.length), b]);
  }
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) {
      const b = Buffer.alloc(8);
      b.writeDoubleBE(v);
      return Buffer.concat([control(3, 8), b]);
    }
    const b = uint(v);
    return Buffer.concat([control(v < 65_536 ? 5 : 6, b.length), b]);
  }
  if (Array.isArray(v)) return Buffer.concat([control(11, v.length), ...v.map(encode)]);
  const entries = Object.entries(v);
  return Buffer.concat([control(7, entries.length), ...entries.flatMap(([k, x]) => [encode(k), encode(x)])]);
}

/** The bits of a network: IPv4 sits under ::/96 in an IPv6 tree. */
function bits(network: string): number[] {
  const [ip, len] = network.split('/') as [string, string];
  if (ip.includes('.')) {
    const v4 = ip.split('.').flatMap((o) => [...Number(o).toString(2).padStart(8, '0')].map(Number));
    return [...Array<number>(96).fill(0), ...v4].slice(0, 96 + Number(len));
  }
  const halves = ip.split('::');
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves[1] ? halves[1].split(':') : [];
  const groups = [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  return groups
    .flatMap((g) => [...parseInt(g, 16).toString(2).padStart(16, '0')].map(Number))
    .slice(0, Number(len));
}

export function writeMmdb(opts: {
  type: string;
  buildEpoch: number;
  records: Array<[network: string, data: Value]>;
}): Buffer {
  const nodes: Array<[number | { data: number } | null, number | { data: number } | null]> = [[null, null]];
  const data: Buffer[] = [];
  let offset = 0;
  for (const [network, value] of opts.records) {
    const encoded = encode(value);
    const ref = { data: offset };
    data.push(encoded);
    offset += encoded.length;
    const path = bits(network);
    let node = 0;
    path.forEach((bit, i) => {
      const slot = bit as 0 | 1;
      if (i === path.length - 1) {
        nodes[node]![slot] = ref;
        return;
      }
      let next = nodes[node]![slot];
      if (typeof next !== 'number') {
        nodes.push([null, null]);
        next = nodes.length - 1;
        nodes[node]![slot] = next;
      }
      node = next;
    });
  }
  const count = nodes.length;
  const value = (r: number | { data: number } | null) =>
    r === null ? count : typeof r === 'number' ? r : count + 16 + r.data;
  const tree = Buffer.alloc(count * 6);
  nodes.forEach(([l, r], i) => {
    tree.writeUIntBE(value(l), i * 6, 3);
    tree.writeUIntBE(value(r), i * 6 + 3, 3);
  });
  const meta = encode({
    node_count: count,
    record_size: 24,
    ip_version: 6,
    database_type: opts.type,
    languages: ['en'],
    binary_format_major_version: 2,
    binary_format_minor_version: 0,
    build_epoch: opts.buildEpoch,
    description: { en: 'Invented test data' },
  });
  return Buffer.concat([
    tree,
    Buffer.alloc(16),
    ...data,
    Buffer.from('abcdef4d61784d696e642e636f6d', 'hex'),
    meta,
  ]);
}

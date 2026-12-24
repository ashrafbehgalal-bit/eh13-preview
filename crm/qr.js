// A QR code drawn in the page itself (ISO/IEC 18004: byte mode, error level M, versions 1 to 10, up to 213 bytes).
// It draws the secret of the authenticator app (crm/guard.js), so nothing is asked of any library or outside service:
// that secret never leaves the page. `node tools/crm/qr-check.mjs` reads what it draws back, without this file.
window.EH13_QR = (() => {
  // For each version: check bytes in a block, then the blocks as [how many, data bytes in each].
  const BLOCKS = [
    null,
    [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]],
    [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]],
  ];
  // Where the small squares stand, on both axes.
  const SQUARES = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
    (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
  ];

  // Multiplying in the field the check bytes are worked out in (x^8 + x^4 + x^3 + x^2 + 1).
  const times = (a, b) => {
    let out = 0;
    for (let bit = 7; bit >= 0; bit -= 1) {
      out = (out << 1) ^ ((out >>> 7) * 0x11d);
      out ^= ((b >>> bit) & 1) * a;
    }
    return out;
  };
  const generator = (count) => {
    const g = new Array(count).fill(0);
    g[count - 1] = 1;
    let root = 1;
    for (let i = 0; i < count; i += 1) {
      for (let j = 0; j < count; j += 1) {
        g[j] = times(g[j], root);
        if (j + 1 < count) g[j] ^= g[j + 1];
      }
      root = times(root, 2);
    }
    return g;
  };
  const checkBytes = (data, count) => {
    const g = generator(count);
    const rest = new Array(count).fill(0);
    for (const byte of data) {
      const lead = byte ^ rest.shift();
      rest.push(0);
      for (let i = 0; i < count; i += 1) rest[i] ^= times(g[i], lead);
    }
    return rest;
  };
  const blocksOf = (version) => BLOCKS[version].slice(1).flatMap(([many, size]) => new Array(many).fill(size));

  // The bytes as the code carries them: how long, the text, padding, then the check bytes, all woven together.
  const codewords = (bytes) => {
    let version = 1;
    let room = 0;
    for (; version <= 10; version += 1) {
      room = blocksOf(version).reduce((sum, size) => sum + size, 0);
      if (4 + (version < 10 ? 8 : 16) + bytes.length * 8 <= room * 8) break;
    }
    if (version > 10) throw new Error('too long for this QR code');
    const bits = [];
    const put = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
    put(4, 4);
    put(bytes.length, version < 10 ? 8 : 16);
    bytes.forEach((byte) => put(byte, 8));
    put(0, Math.min(4, room * 8 - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < room * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

    const count = BLOCKS[version][0];
    let from = 0;
    const blocks = blocksOf(version).map((size) => { const part = data.slice(from, from + size); from += size; return part; });
    const checks = blocks.map((part) => checkBytes(part, count));
    const out = [];
    for (let i = 0; i < Math.max(...blocks.map((part) => part.length)); i += 1) blocks.forEach((part) => { if (i < part.length) out.push(part[i]); });
    for (let i = 0; i < count; i += 1) checks.forEach((part) => out.push(part[i]));
    return { version, bytes: out };
  };

  const draw = (version, bytes) => {
    const size = version * 4 + 17;
    const dark = Array.from({ length: size }, () => new Array(size).fill(false));
    const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (x, y, on) => { dark[y][x] = on; fixed[y][x] = true; };

    for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    // The three big squares with the light line round them, then the small ones.
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy += 1) {
        for (let dx = -4; dx <= 4; dx += 1) {
          const far = Math.max(Math.abs(dx), Math.abs(dy));
          if (cx + dx >= 0 && cx + dx < size && cy + dy >= 0 && cy + dy < size) set(cx + dx, cy + dy, far !== 2 && far !== 4);
        }
      }
    }
    const at = SQUARES[version];
    const end = at.length - 1;
    at.forEach((cx, i) => at.forEach((cy, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === end) || (i === end && j === 0)) return;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    if (version >= 7) {
      let rest = version;
      for (let i = 0; i < 12; i += 1) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
      const bits = (version << 12) | rest;
      for (let i = 0; i < 18; i += 1) {
        const on = ((bits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        set(a, b, on);
        set(b, a, on);
      }
    }
    // Which mask was used and the error level (M is 0), twice.
    const format = (mask) => {
      let rest = mask;
      for (let i = 0; i < 10; i += 1) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
      const bits = ((mask << 10) | rest) ^ 0x5412;
      const on = (i) => ((bits >>> i) & 1) === 1;
      for (let i = 0; i <= 5; i += 1) set(8, i, on(i));
      set(8, 7, on(6));
      set(8, 8, on(7));
      set(7, 8, on(8));
      for (let i = 9; i < 15; i += 1) set(14 - i, 8, on(i));
      for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, on(i));
      for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, on(i));
      set(8, size - 8, true);
    };
    format(0);

    // The bytes, two columns at a time, up and down, from the bottom corner.
    let bit = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step += 1) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        for (const x of [right, right - 1]) {
          if (fixed[y][x]) continue;
          dark[y][x] = bit < bytes.length * 8 && ((bytes[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1;
          bit += 1;
        }
      }
    }

    const turn = (mask) => { for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (!fixed[y][x] && MASKS[mask](x, y)) dark[y][x] = !dark[y][x]; };
    // How hard the picture is to read: long runs, blocks of one colour, what looks like a big square, too dark or too light.
    const penalty = () => {
      let score = 0;
      const lines = [...dark, ...dark.map((_, x) => dark.map((row) => row[x]))];
      for (const line of lines) {
        let run = 1;
        for (let i = 1; i <= size; i += 1) {
          if (i < size && line[i] === line[i - 1]) { run += 1; continue; }
          if (run >= 5) score += run - 2;
          run = 1;
        }
        const text = line.map((on) => (on ? 1 : 0)).join('');
        for (let i = 0; i + 11 <= size; i += 1) if (['10111010000', '00001011101'].includes(text.slice(i, i + 11))) score += 40;
      }
      let count = 0;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          if (dark[y][x]) count += 1;
          if (x + 1 < size && y + 1 < size && dark[y][x] === dark[y][x + 1] && dark[y][x] === dark[y + 1][x] && dark[y][x] === dark[y + 1][x + 1]) score += 3;
        }
      }
      return score + Math.floor(Math.abs(count * 20 - size * size * 10) / (size * size)) * 10;
    };
    let best = 0;
    let least = Infinity;
    for (let mask = 0; mask < 8; mask += 1) {
      turn(mask);
      format(mask);
      const score = penalty();
      if (score < least) { least = score; best = mask; }
      turn(mask);
    }
    turn(best);
    format(best);
    return dark;
  };

  const modules = (text) => {
    const { version, bytes } = codewords([...new TextEncoder().encode(text)]);
    return draw(version, bytes);
  };
  // An <svg> with the light border a reader needs, dark on light whatever the page's colours are.
  const svg = (text, label) => {
    const rows = modules(text);
    const side = rows.length + 8;
    let path = '';
    rows.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x + 4} ${y + 4}h1v1h-1z`; }));
    const ns = 'http://www.w3.org/2000/svg';
    const el = document.createElementNS(ns, 'svg');
    el.setAttribute('viewBox', `0 0 ${side} ${side}`);
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', label);
    el.setAttribute('shape-rendering', 'crispEdges');
    const ground = document.createElementNS(ns, 'rect');
    ground.setAttribute('width', side);
    ground.setAttribute('height', side);
    ground.setAttribute('fill', '#fff');
    const ink = document.createElementNS(ns, 'path');
    ink.setAttribute('d', path);
    ink.setAttribute('fill', '#000');
    el.append(ground, ink);
    return el;
  };
  return { modules, svg, checkBytes };
})();

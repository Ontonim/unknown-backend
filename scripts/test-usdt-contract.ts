/**
 * SHUDHU testnet: nijeder "Test USDT" (ERC-20, 18 decimal). Solidity compiler lage na: choto EVM code haate lekha.
 * Puro supply shurutei tester account-gulo-te bhag hoy. Pore ar banano jay na: mint, owner, fee kichu nai.
 */
import { keccak256, stringToHex, toHex } from 'viem';

const OPS: Record<string, number> = {
  ADD: 0x01, SUB: 0x03, LT: 0x10, EQ: 0x14, AND: 0x16, SHR: 0x1c, SHA3: 0x20, CALLER: 0x33, CALLVALUE: 0x34, CALLDATALOAD: 0x35, CODECOPY: 0x39,
  POP: 0x50, MSTORE: 0x52, SLOAD: 0x54, SSTORE: 0x55, JUMP: 0x56, JUMPI: 0x57, JUMPDEST: 0x5b,
  DUP1: 0x80, DUP2: 0x81, DUP3: 0x82, DUP4: 0x83, SWAP1: 0x90, LOG3: 0xa3, RETURN: 0xf3, REVERT: 0xfd,
};

/** "0x.." = PUSH, "@x" = label-er jayga, "x:" = label, baki opcode */
function assemble(src: string): string {
  const tokens = src.replace(/\/\/.*$/gm, '').split(/\s+/).filter(Boolean);
  const labels = new Map<string, number>();
  const bytes: (number | { label: string })[] = [];
  for (const t of tokens) {
    if (t.endsWith(':')) {
      labels.set(t.slice(0, -1), bytes.length);
      bytes.push(OPS.JUMPDEST!);
    } else if (t.startsWith('@')) {
      bytes.push(0x61, { label: t.slice(1) }, 0);
    } else if (t.startsWith('0x')) {
      const hex = t.slice(2).length % 2 ? `0${t.slice(2)}` : t.slice(2);
      bytes.push(0x5f + hex.length / 2, ...Buffer.from(hex, 'hex'));
    } else {
      const op = OPS[t];
      if (op === undefined) throw new Error(`unknown op ${t}`);
      bytes.push(op);
    }
  }
  const out = Buffer.alloc(bytes.length);
  bytes.forEach((b, i) => {
    if (typeof b === 'number') return void (out[i] = out[i]! | b);
    const at = labels.get(b.label);
    if (at === undefined) throw new Error(`no label ${b.label}`);
    out.writeUInt16BE(at, i);
  });
  return out.toString('hex');
}

const topic = (sig: string) => keccak256(stringToHex(sig));
const selector = (sig: string) => topic(sig).slice(0, 10);
const TRANSFER = topic('Transfer(address,address,uint256)');
const APPROVAL = topic('Approval(address,address,uint256)');
const MASK = `0x${'ff'.repeat(20)}`;
const address = (offset: string) => `${offset} CALLDATALOAD ${MASK} AND`;
/** Text ferot (32 byte-er moddhe) */
const text = (s: string) => `0x20 0x00 MSTORE ${toHex(s.length, { size: 1 })} 0x20 MSTORE ${stringToHex(s, { size: 32 })} 0x40 MSTORE 0x60 0x00 RETURN`;

export const TEST_USDT = { name: 'Test USDT', symbol: 'tUSDT', decimals: 18 } as const;

/** Balance-er slot = address nije; allowance-er slot = keccak(owner, spender) */
const runtime = (supply: bigint) =>
  assemble(`
  CALLVALUE @fail JUMPI
  0x00 CALLDATALOAD 0xe0 SHR
  DUP1 ${selector('transfer(address,uint256)')} EQ @transfer JUMPI
  DUP1 ${selector('balanceOf(address)')} EQ @balanceOf JUMPI
  DUP1 ${selector('decimals()')} EQ @decimals JUMPI
  DUP1 ${selector('symbol()')} EQ @symbol JUMPI
  DUP1 ${selector('name()')} EQ @name JUMPI
  DUP1 ${selector('totalSupply()')} EQ @totalSupply JUMPI
  DUP1 ${selector('approve(address,uint256)')} EQ @approve JUMPI
  DUP1 ${selector('allowance(address,address)')} EQ @allowance JUMPI
  DUP1 ${selector('transferFrom(address,address,uint256)')} EQ @transferFrom JUMPI
  fail: 0x00 DUP1 REVERT
  ret: 0x00 MSTORE 0x20 0x00 RETURN

  name: ${text(TEST_USDT.name)}
  symbol: ${text(TEST_USDT.symbol)}
  decimals: ${toHex(TEST_USDT.decimals)} @ret JUMP
  totalSupply: ${toHex(supply)} @ret JUMP
  balanceOf: ${address('0x04')} SLOAD @ret JUMP

  transfer: CALLER ${address('0x04')} 0x24 CALLDATALOAD @move JUMP

  // [from to amount]
  move:
    DUP3 SLOAD DUP2 DUP2 LT @fail JUMPI     // balance < amount
    DUP2 SWAP1 SUB DUP4 SSTORE              // from -= amount
    DUP2 SLOAD DUP2 ADD DUP3 SSTORE         // to += amount
    0x00 MSTORE SWAP1 ${TRANSFER} 0x20 0x00 LOG3
    0x01 @ret JUMP

  approve:
    CALLER 0x00 MSTORE ${address('0x04')} 0x20 MSTORE
    0x24 CALLDATALOAD 0x40 0x00 SHA3 SSTORE
    0x24 CALLDATALOAD 0x00 MSTORE ${address('0x04')} CALLER ${APPROVAL} 0x20 0x00 LOG3
    0x01 @ret JUMP

  allowance:
    ${address('0x04')} 0x00 MSTORE ${address('0x24')} 0x20 MSTORE
    0x40 0x00 SHA3 SLOAD @ret JUMP

  transferFrom:
    ${address('0x04')} 0x00 MSTORE CALLER 0x20 MSTORE
    0x40 0x00 SHA3 DUP1 SLOAD 0x44 CALLDATALOAD  // [slot allowed amount]
    DUP1 DUP3 LT @fail JUMPI
    SWAP1 SUB SWAP1 SSTORE
    ${address('0x04')} ${address('0x24')} 0x44 CALLDATALOAD @move JUMP
`);

export type TestHolder = { address: string; units: bigint };

/** Deploy-er data: protteke nijer poriman pay (ekta kore Transfer log), tarpor contract-er code boshe */
export function testUsdtCode(holders: TestHolder[]): { deploy: `0x${string}`; runtime: `0x${string}` } {
  if (new Set(holders.map((h) => h.address.toLowerCase())).size !== holders.length) throw new Error('The same address is there twice.');
  const code = runtime(holders.reduce((n, h) => n + h.units, 0n));
  const size = toHex(code.length / 2, { size: 2 });
  const give = holders.map((h) => {
    const to = h.address.toLowerCase();
    return `${toHex(h.units)} ${to} SSTORE ${toHex(h.units)} 0x00 MSTORE ${to} 0x00 ${TRANSFER} 0x20 0x00 LOG3`;
  });
  const init = (offset: number) => assemble(`${give.join(' ')} ${size} ${toHex(offset, { size: 2 })} 0x00 CODECOPY ${size} 0x00 RETURN`);
  const head = init(init(0).length / 2);
  return { deploy: `0x${head}${code}`, runtime: `0x${code}` };
}

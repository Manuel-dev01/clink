// Print the testnet CKB balance (and live cell count) of one or more addresses.
// Usage: npx tsx scripts/balance.ts <ckt1...> [ckt1...]
import { ccc } from "@ckb-ccc/core";

const client = new ccc.ClientPublicTestnet();
for (const a of process.argv.slice(2)) {
  const { script } = await ccc.Address.fromString(a, client);
  let cells = 0;
  let total = 0n;
  for await (const cell of client.findCellsByLock(script, null, true)) {
    cells++;
    total += cell.cellOutput.capacity;
  }
  console.log(`${a.slice(0, 14)}…${a.slice(-6)}  ${ccc.fixedPointToString(total)} CKB in ${cells} cells`);
}

process.exit(0);

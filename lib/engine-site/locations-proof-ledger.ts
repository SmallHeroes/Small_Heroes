import os from 'node:os';
import path from 'node:path';

/**
 * The one claim ledger of every locations-sheet proof on this machine. It is fixed in code and shared by every checkout and run, so no run
 * input or output path can choose a fresh claim namespace: a copied input with new folders finds the original claims. Each order's claims
 * live in `<root>/<orderId>/`.
 */
export function locationsProofLedgerRoot() {
  return path.join(os.homedir(), '.small-heroes', 'locations-proof-ledger');
}

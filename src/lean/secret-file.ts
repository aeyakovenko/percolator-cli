/**
 * Persist a SECRET (a keypair file) so that only the owner can read it.
 * `writeFileSync(path, data, { mode: 0o600 })` alone is not enough: `mode` only applies when the file is CREATED, so a
 * file that already existed with the default umask (0644 / 0664) would stay group/world-readable. Here the permissions
 * are tightened on the open descriptor BEFORE the secret is written, whether the file is new or not.
 */
import * as fs from "fs";

export function writeSecretFile(path: string, data: string | Uint8Array): void {
  const fd = fs.openSync(path, "w", 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}

// SPDX-License-Identifier: GPL-3.0-only
self.onmessage = async ({ data: { vkey, signals, proof } }) => {
  try {
    importScripts("snarkjs.min.js");
    self.postMessage(await snarkjs.groth16.verify(vkey, signals, proof));
  } catch {
    self.postMessage(null);
  }
};

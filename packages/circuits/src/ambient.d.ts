declare module "circomlibjs" {
  export interface PoseidonInstance {
    (inputs: readonly (bigint | number | string)[]): Uint8Array;
    F: {
      toString(v: Uint8Array): string;
    };
  }
  export function buildPoseidon(): Promise<PoseidonInstance>;
  export const poseidonContract: {
    createCode(nInputs: number): string;
    generateABI(nInputs: number): readonly unknown[];
  };
}

declare module "snarkjs" {
  export type CircuitSignals = Record<string, unknown>;
  export interface Groth16Proof {
    pi_a: string[];
    pi_b: string[][];
    pi_c: string[];
    protocol: string;
    curve: string;
  }
  export const r1cs: {
    info(r1csPath: string): Promise<{ nConstraints: number; nPubInputs: number; nOutputs: number }>;
  };
  export const curves: {
    getCurveFromName(name: string): Promise<unknown>;
  };
  export const powersOfTau: {
    newAccumulator(curve: unknown, power: number, outPath: string): Promise<void>;
    contribute(inPath: string, outPath: string, name: string, entropy: string): Promise<void>;
    preparePhase2(inPath: string, outPath: string): Promise<void>;
  };
  export const zKey: {
    newZKey(r1csPath: string, ptauPath: string, zkeyPath: string): Promise<void>;
    contribute(inPath: string, outPath: string, name: string, entropy: string): Promise<void>;
    exportVerificationKey(zkeyPath: string): Promise<Record<string, unknown>>;
    exportSolidityVerifier(zkeyPath: string, templates: { groth16: string }): Promise<string>;
  };
  export const groth16: {
    fullProve(
      input: CircuitSignals,
      wasmFile: string | Uint8Array,
      zkeyFile: string | Uint8Array
    ): Promise<{ proof: Groth16Proof; publicSignals: string[] }>;
    verify(vk: Record<string, unknown>, publicSignals: readonly string[], proof: Groth16Proof): Promise<boolean>;
    exportSolidityCallData(proof: Groth16Proof, publicSignals: readonly string[]): Promise<string>;
  };
}

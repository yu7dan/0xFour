declare module "snarkjs" {
  export const groth16: {
    fullProve(input: Record<string, any>, wasmFile: string, zkeyFile: string): Promise<{ proof: any; publicSignals: string[] }>;
    exportSolidityCallData(proof: any, publicSignals: string[]): Promise<string>;
  };
}
declare module "circomlibjs" {
  export function buildPoseidon(): Promise<any>;
}

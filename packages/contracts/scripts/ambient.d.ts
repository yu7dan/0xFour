declare module "snarkjs" {
  export namespace groth16 {
    export function fullProve(
      input: Record<string, unknown>,
      wasmFile: string | Uint8Array,
      zkeyFileName: string | Uint8Array
    ): Promise<{
      proof: {
        pi_a: [string, string, string];
        pi_b: [[string, string], [string, string], [string, string]];
        pi_c: [string, string, string];
      };
      publicSignals: string[];
    }>;

    export function verify(
      vKey: unknown,
      publicSignals: readonly string[],
      proof: unknown
    ): Promise<boolean>;
  }
}

declare module "circomlibjs" {
  export function buildPoseidon(): Promise<
    ((inputs: readonly bigint[]) => unknown) & {
      F: { toString(x: unknown): string };
    }
  >;
}

import { buildPoseidon } from "circomlibjs";
import { assertCanonicalField, DOMAIN_TAGS, PROTOCOL_VERSION, addressToField } from "./constants.js";

export interface DomainHasher {
  p2(a: bigint, b: bigint): bigint;
  hash(tag: bigint, inputs: readonly bigint[]): bigint;
  domainLaunch(chainId: bigint, pool: string, token: string, launchId: bigint): bigint;
  commitment(domainLaunch: bigint, depositor: string, secret: bigint): bigint;
  ticketLeaf(domainLaunch: bigint, depositor: string, tier: number, commitment: bigint): bigint;
  ticketNode(level: number, left: bigint, right: bigint): bigint;
  nullifier(domainLaunch: bigint, secret: bigint, depositor: string): bigint;
  payoutBind(
    domainLaunch: bigint,
    nullifier: bigint,
    tier: number,
    recipient: string,
    relayerPacked: bigint
  ): bigint;
}

let cachedHasherPromise: Promise<DomainHasher> | undefined;

export function getDomainHasher(): Promise<DomainHasher> {
  if (!cachedHasherPromise) {
    cachedHasherPromise = buildPoseidon().then((poseidon) => {
      const F = poseidon.F;

      const p2 = (a: bigint, b: bigint): bigint => {
        assertCanonicalField(a, "poseidon.a");
        assertCanonicalField(b, "poseidon.b");
        const raw = poseidon([a, b]);
        return BigInt(F.toString(raw));
      };

      const hash = (tag: bigint, inputs: readonly bigint[]): bigint => {
        if (inputs.length === 0) throw new Error("DomainHash requires >= 1 input");
        let acc = p2(tag, BigInt(inputs.length));
        for (const x of inputs) {
          acc = p2(acc, x);
        }
        return acc;
      };

      return {
        p2,
        hash,
        domainLaunch(chainId: bigint, pool: string, token: string, launchId: bigint): bigint {
          return hash(DOMAIN_TAGS.launch, [
            PROTOCOL_VERSION,
            chainId,
            addressToField(pool),
            addressToField(token),
            assertCanonicalField(launchId, "launchId"),
          ]);
        },
        commitment(domainLaunch: bigint, depositor: string, secret: bigint): bigint {
          return hash(DOMAIN_TAGS.commit, [
            domainLaunch,
            addressToField(depositor),
            assertCanonicalField(secret, "secret"),
          ]);
        },
        ticketLeaf(domainLaunch: bigint, depositor: string, tier: number, commitment: bigint): bigint {
          if (!Number.isInteger(tier) || tier < 0 || tier > 4) {
            throw new RangeError(`Invalid tier: ${tier}`);
          }
          return hash(DOMAIN_TAGS.ticket, [
            domainLaunch,
            addressToField(depositor),
            BigInt(tier),
            assertCanonicalField(commitment, "commitment"),
          ]);
        },
        ticketNode(level: number, left: bigint, right: bigint): bigint {
          return hash(DOMAIN_TAGS.ticketNode, [BigInt(level), left, right]);
        },
        nullifier(domainLaunch: bigint, secret: bigint, depositor: string): bigint {
          return hash(DOMAIN_TAGS.spend, [
            domainLaunch,
            assertCanonicalField(secret, "secret"),
            addressToField(depositor),
          ]);
        },
        payoutBind(
          domainLaunch: bigint,
          nullifier: bigint,
          tier: number,
          recipient: string,
          relayerPacked: bigint
        ): bigint {
          return hash(DOMAIN_TAGS.payout, [
            domainLaunch,
            assertCanonicalField(nullifier, "nullifier"),
            BigInt(tier),
            addressToField(recipient),
            assertCanonicalField(relayerPacked, "relayerPacked"),
          ]);
        },
      };
    });
  }
  return cachedHasherPromise!;
}

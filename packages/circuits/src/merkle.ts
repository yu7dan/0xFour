/**
 * Depth-12 Poseidon Merkle tree matching on-chain incremental insertion and `claim.circom`.
 * Empty leaf = 0; level i parent = H(1003, i, left, right).
 */
import { assertCanonicalField, MAX_PARTICIPANTS, MERKLE_DEPTH } from "./constants.js";

export interface TicketNodeHasher {
  ticketNode(level: number, left: bigint, right: bigint): bigint;
}

export interface MerkleProof {
  root: bigint;
  leaf: bigint;
  index: number;
  indexBits: number[];
  siblings: bigint[];
}

export class TicketMerkleTree {
  readonly depth = MERKLE_DEPTH;
  readonly zeros: bigint[];
  private readonly levels: Map<number, bigint>[];
  private readonly leavesList: bigint[] = [];

  constructor(private readonly hasher: TicketNodeHasher) {
    this.zeros = new Array<bigint>(this.depth + 1);
    this.zeros[0] = 0n;
    for (let i = 0; i < this.depth; i++) {
      this.zeros[i + 1] = hasher.ticketNode(i, this.zeros[i]!, this.zeros[i]!);
    }
    this.levels = Array.from({ length: this.depth + 1 }, () => new Map<number, bigint>());
  }

  get size(): number {
    return this.leavesList.length;
  }

  get emptyRoot(): bigint {
    return this.zeros[this.depth]!;
  }

  get root(): bigint {
    return this.levels[this.depth]!.get(0) ?? this.zeros[this.depth]!;
  }

  get leaves(): readonly bigint[] {
    return this.leavesList;
  }

  insert(leaf: bigint): { index: number; root: bigint } {
    assertCanonicalField(leaf, "leaf");
    if (leaf === 0n) throw new Error("Cannot insert zero leaf");
    const index = this.leavesList.length;
    if (index >= MAX_PARTICIPANTS) throw new Error("Merkle tree capacity (4096) exceeded");

    this.leavesList.push(leaf);
    let curIndex = index;
    let curHash = leaf;
    this.levels[0]!.set(curIndex, curHash);

    for (let level = 0; level < this.depth; level++) {
      const isRight = (curIndex & 1) === 1;
      const siblingIndex = isRight ? curIndex - 1 : curIndex + 1;
      const sibling = this.levels[level]!.get(siblingIndex) ?? this.zeros[level]!;
      const left = isRight ? sibling : curHash;
      const right = isRight ? curHash : sibling;
      curHash = this.hasher.ticketNode(level, left, right);
      curIndex >>= 1;
      this.levels[level + 1]!.set(curIndex, curHash);
    }

    return { index, root: curHash };
  }

  static fromLeaves(hasher: TicketNodeHasher, leaves: readonly bigint[]): TicketMerkleTree {
    const tree = new TicketMerkleTree(hasher);
    for (const leaf of leaves) {
      tree.insert(leaf);
    }
    return tree;
  }

  proof(index: number): MerkleProof {
    if (!Number.isInteger(index) || index < 0 || index >= this.leavesList.length) {
      throw new RangeError(`Leaf index out of range: ${index}`);
    }
    const indexBits: number[] = [];
    const siblings: bigint[] = [];
    let curIndex = index;

    for (let level = 0; level < this.depth; level++) {
      const bit = curIndex & 1;
      indexBits.push(bit);
      const siblingIndex = bit === 1 ? curIndex - 1 : curIndex + 1;
      siblings.push(this.levels[level]!.get(siblingIndex) ?? this.zeros[level]!);
      curIndex >>= 1;
    }

    return {
      root: this.root,
      leaf: this.leavesList[index]!,
      index,
      indexBits,
      siblings,
    };
  }
}

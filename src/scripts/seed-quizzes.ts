import "dotenv/config";
import { createQuiz } from "@/domain/quizzes";

/**
 * Seed global (library) Zcash-ecosystem quizzes — pool_id null, no reward,
 * playable by anyone at /quizzes. Run once against your DB: `npm run seed:quizzes`.
 * Safe to re-run (it just adds another copy), so run deliberately.
 */

const basics = {
  title: "Zcash Basics",
  description: "The essentials of Zcash: privacy, addresses, and supply.",
  passPct: 70,
  questions: [
    {
      prompt: "What cryptography gives Zcash its optional privacy?",
      options: ["Zero-knowledge proofs (zk-SNARKs)", "Proof of Stake", "CoinJoin mixing", "Ring signatures"],
      correctIndex: 0,
      explanation: "Zcash uses zero-knowledge proofs (zk-SNARKs) so a shielded transaction can be verified without revealing sender, receiver, or amount.",
    },
    {
      prompt: "A Sapling shielded address starts with which prefix?",
      options: ["t1", "zs", "bc1", "0x"],
      correctIndex: 1,
      explanation: "Sapling shielded addresses begin with 'zs'. Transparent addresses begin with 't'.",
    },
    {
      prompt: "What is a Unified Address (UA)?",
      options: [
        "A single address bundling multiple receiver types (e.g. Orchard + Sapling + transparent)",
        "An address shared across all Zcash users",
        "A transparent-only address",
        "A one-time address that expires after use",
      ],
      correctIndex: 0,
      explanation: "A UA (starts with 'u') bundles several receiver types so senders automatically use the best one their wallet supports.",
    },
    {
      prompt: "What is the maximum supply of ZEC?",
      options: ["21 million", "84 million", "100 million", "Unlimited"],
      correctIndex: 0,
      explanation: "Like Bitcoin, Zcash has a capped supply of 21 million ZEC.",
    },
    {
      prompt: "Which shielded pool did network upgrade NU5 introduce?",
      options: ["Sprout", "Sapling", "Orchard", "Halo"],
      correctIndex: 2,
      explanation: "NU5 (2022) introduced the Orchard shielded pool, which uses the Halo 2 proving system (no trusted setup).",
    },
  ],
};

const forDevs = {
  title: "Zcash for Developers",
  description: "The modern Zcash dev stack: node, wallet, indexer, and fees.",
  passPct: 70,
  questions: [
    {
      prompt: "Which is the Zcash Foundation's full-node implementation?",
      options: ["Zebra", "Bitcoin Core", "Geth", "zcashd"],
      correctIndex: 0,
      explanation: "Zebra is the Zcash Foundation's node. zcashd has been deprecated in favour of Zebra + Zallet.",
    },
    {
      prompt: "Which component serves lightwallets over gRPC?",
      options: ["Zaino", "Infura", "The Graph", "Alchemy"],
      correctIndex: 0,
      explanation: "Zaino is the indexer that serves lightwallet clients (the lightwalletd-compatible gRPC endpoint).",
    },
    {
      prompt: "What does ZIP stand for?",
      options: ["Zcash Improvement Proposal", "Zero-knowledge Interchange Protocol", "Zcash Integration Package", "Zonal IP"],
      correctIndex: 0,
      explanation: "A ZIP is a Zcash Improvement Proposal — the design document process for protocol changes.",
    },
    {
      prompt: "Which ZIP defines Zcash's current fee mechanism?",
      options: ["ZIP-317", "EIP-1559", "ZIP-32", "BIP-39"],
      correctIndex: 0,
      explanation: "ZIP-317 defines the conventional fee rule (per logical input/output), giving predictable fees.",
    },
    {
      prompt: "What does a ZIP-32 account give you under one seed?",
      options: [
        "A hierarchy of separate accounts/addresses derived from one seed",
        "A single transparent address",
        "A smart contract account",
        "A multisig wallet only",
      ],
      correctIndex: 0,
      explanation: "ZIP-32 is hierarchical deterministic derivation: many accounts and addresses from a single seed — the model zcoops uses for per-pool accounts.",
    },
  ],
};

(async () => {
  for (const q of [basics, forDevs]) {
    // Library quizzes: anyone can play on their own, or host one live for a meetup.
    const r = await createQuiz({ poolId: null, gatesClaims: false, mode: "both", scoring: "speed", ...q });
    console.log(r.ok ? `✓ seeded quiz: ${q.title} (${r.quizId})` : `✗ ${q.title}: ${r.reason}`);
  }
  process.exit(0);
})();

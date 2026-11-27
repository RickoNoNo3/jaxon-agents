console.error("Refusing to pack or publish a checkout. Use node scripts/pack-candidate.mjs --out <directory outside the checkout>.");
process.exitCode = 1;

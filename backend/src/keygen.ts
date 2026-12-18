import { createSigner, newSigningKey } from './signing.ts';

// Prints a key on one line for AUTODEPLOY_SIGNING_KEY. Nothing is written to disk.
const pem = newSigningKey();
const signer = await createSigner(pem);
console.log(`AUTODEPLOY_SIGNING_KEY="${pem.trim().replaceAll('\n', '\\n')}"`);
console.error(`Public key ${signer.keyid}: ${signer.publicKey}`);

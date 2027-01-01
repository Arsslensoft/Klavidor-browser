// Whether a web vault's manifest of file hashes is one a Klavidor release signed: with Ed25519 and with ML-DSA-87, over the
// manifest's bytes as served, and both must verify (the server's docs/web-integrity.md). The background fetches the files and
// compares them (src/background/web-integrity.ts); only the signatures are checked here, with no vault.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart' as c;
import 'package:klavidor_core/crypto/account/ed25519_scalar.dart';
import 'package:klavidor_core/crypto/ml_dsa.dart';

/// What both signatures are made over, before the manifest's own bytes.
const webManifestLabel = 'klavidor-web-manifest-v1\n';

Future<bool> verifyWebManifest({
  required Uint8List manifest,
  required Uint8List ed25519,
  required Uint8List mlDsa87,
  required Uint8List ed25519Key,
  required Uint8List mlDsa87Key,
}) async {
  if (ed25519Key.length != 32 || mlDsa87Key.length != MlDsa87.publicKeyLength) return false;
  if (ed25519.length != 64 || mlDsa87.length != MlDsa87.signatureLength) return false;
  if (!isCanonicalEd25519Scalar(Uint8List.sublistView(ed25519, 32, 64))) return false;
  final message = Uint8List.fromList([...utf8.encode(webManifestLabel), ...manifest]);
  final postQuantum = MlDsa87.verify(mlDsa87Key, message, mlDsa87);
  final classical = await c.Ed25519().verify(
    message,
    signature: c.Signature(ed25519, publicKey: c.SimplePublicKey(ed25519Key, type: c.KeyPairType.ed25519)),
  );
  return postQuantum & classical;
}

/// [verifyWebManifest] of what the background gives, all in standard base64: `{manifest, ed25519, mldsa87, publicEd25519,
/// publicMldsa87}`. False for anything that isn't that.
Future<bool> verifyWebManifestArgs(Object? args) async {
  if (args is! Map<String, Object?>) return false;
  final Uint8List manifest, ed25519, mlDsa87, ed25519Key, mlDsa87Key;
  try {
    manifest = base64.decode(args['manifest']! as String);
    ed25519 = base64.decode(args['ed25519']! as String);
    mlDsa87 = base64.decode(args['mldsa87']! as String);
    ed25519Key = base64.decode(args['publicEd25519']! as String);
    mlDsa87Key = base64.decode(args['publicMldsa87']! as String);
  } on Object {
    return false;
  }
  return verifyWebManifest(manifest: manifest, ed25519: ed25519, mlDsa87: mlDsa87, ed25519Key: ed25519Key, mlDsa87Key: mlDsa87Key);
}

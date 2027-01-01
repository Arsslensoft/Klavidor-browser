// The web vault's signed manifest: both signatures, over the label and the manifest's bytes as served.
import 'dart:convert';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart' as c;
import 'package:klavidor_core/crypto/ml_dsa.dart';
import 'package:klavidor_extension_core/src/web_manifest.dart';
import 'package:test/test.dart';

void main() {
  final manifest = utf8.encode('{"version":1,"release":"0.6.0","commit":"","files":{}}');
  final message = Uint8List.fromList([...utf8.encode(webManifestLabel), ...manifest]);

  test('takes only a manifest both keys signed', () async {
    final mlDsa = MlDsa87.keygen();
    final pair = await c.Ed25519().newKeyPair();
    final edKey = (await pair.extractPublicKey()).bytes;
    final args = {
      'manifest': base64.encode(manifest),
      'ed25519': base64.encode((await c.Ed25519().sign(message, keyPair: pair)).bytes),
      'mldsa87': base64.encode(MlDsa87.sign(mlDsa.secretKey, message)),
      'publicEd25519': base64.encode(edKey),
      'publicMldsa87': base64.encode(mlDsa.publicKey),
    };
    expect(await verifyWebManifestArgs(args), isTrue);
    expect(
      await verifyWebManifestArgs({
        ...args,
        'manifest': base64.encode([...manifest, 0x20]),
      }),
      isFalse,
    );
    // One good signature is not enough, whichever it is
    final other = MlDsa87.keygen();
    expect(await verifyWebManifestArgs({...args, 'publicMldsa87': base64.encode(other.publicKey)}), isFalse);
    final stranger = await c.Ed25519().newKeyPair();
    expect(await verifyWebManifestArgs({...args, 'publicEd25519': base64.encode((await stranger.extractPublicKey()).bytes)}), isFalse);
    expect(await verifyWebManifestArgs({...args, 'ed25519': 'not base64'}), isFalse);
    expect(await verifyWebManifestArgs('nothing'), isFalse);
  });
}

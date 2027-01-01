// The browser's own IndexedDB and WebCrypto behind the second key: `dart test -p chrome -c dart2wasm` on this file.
@TestOn('browser')
library;

import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'package:klavidor_core/crypto/ml_dsa_provider.dart';
import 'package:klavidor_core/features/sync/klavidor/km_device_proof.dart';
import 'package:klavidor_extension_core/src/js/device_keys.dart';
import 'package:klavidor_extension_core/src/js/globals.dart';
import 'package:test/test.dart';
import 'package:web/web.dart' as web;

/// The record under [tag] as IndexedDB holds it, changed by [change] and put back when there is one.
Future<JSObject> _record(String tag, [void Function(JSObject record)? change]) async {
  final db = await awaitRequest(globalIndexedDb.open('kemlock-device-keys', 1)) as web.IDBDatabase;
  try {
    final read = db.transaction('keys'.toJS, 'readonly').objectStore('keys').get(tag.toJS);
    final record = (await awaitRequest(read))! as JSObject;
    if (change != null) {
      change(record);
      await awaitRequest(db.transaction('keys'.toJS, 'readwrite').objectStore('keys').put(record, tag.toJS));
    }
    return record;
  } finally {
    db.close();
  }
}

Future<void> _signs(KmPqDeviceKey key) async {
  final message = Uint8List.fromList(List.filled(88, 5));
  expect(mlDsa.verify(MlDsaLevel.l87, await key.publicKey(), message, await key.sign(message)), isTrue);
}

void main() {
  final keys = WebCryptoDeviceKeys();

  test('the second key is sealed beside its P-256 key, and signs when it is read again', () async {
    await keys.create('dpop.sealed');
    final made = (await keys.secondKey('dpop.sealed').readOrMake())!;

    await _signs(made);
    expect(await (await keys.secondKey('dpop.sealed').read())!.publicKey(), await made.publicKey());
    final second = (await _record('dpop.sealed')).getProperty<JSObject>('second'.toJS);
    expect(second.getProperty<JSObject>('key'.toJS).getProperty<JSBoolean>('extractable'.toJS).toDart, isFalse);
    // The 32-byte seed and the tag of AES-GCM
    expect(second.getProperty<JSArrayBuffer>('seed'.toJS).toDart.lengthInBytes, 48);
  });

  test('two that make one at once end with the same key', () async {
    await keys.create('dpop.twice');
    final both = await Future.wait([keys.secondKey('dpop.twice').readOrMake(), keys.secondKey('dpop.twice').readOrMake()]);

    expect(await both.first!.publicKey(), await both.last!.publicKey());
  });

  test('there is none without the P-256 key, and none once it is deleted', () async {
    expect(await keys.secondKey('dpop.absent').readOrMake(), isNull);

    await keys.create('dpop.gone');
    await keys.secondKey('dpop.gone').readOrMake();
    await keys.delete('dpop.gone');
    expect(await keys.secondKey('dpop.gone').read(), isNull);
  });

  test('a seed that no longer opens is none, and no other takes its place', () async {
    await keys.create('dpop.broken');
    await keys.secondKey('dpop.broken').readOrMake();
    await _record('dpop.broken', (record) => record.getProperty<JSObject>('second'.toJS).setProperty('iv'.toJS, Uint8List(12).toJS));

    expect(await keys.secondKey('dpop.broken').read(), isNull);
    expect(await keys.secondKey('dpop.broken').readOrMake(), isNull);
  });
}

// The device key of Klavidor Server (design D6, add-kemlock-server-sync design 2): a WebCrypto ECDSA P-256 key made
// non-extractable, kept in the extension's IndexedDB. The page and the content scripts can't read it, and it can't be copied out
// of the browser's profile as a key. Signing goes through `crypto.subtle.sign`, which gives the 64 bytes `r || s` of a JWS.
import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'package:klavidor_core/crypto/bytes.dart' show randomBytes;
import 'package:klavidor_core/features/sync/klavidor/km_device_key.dart';
import 'package:klavidor_core/features/sync/klavidor/km_device_proof.dart';
import 'package:web/web.dart' as web;

import '../platform.dart';
import 'globals.dart';

const _database = 'kemlock-device-keys';
const _store = 'keys';

/// The member of a tag's record that holds the second key: `{key, iv, seed}`, the seed sealed by `key`.
const _second = 'second';

JSObject get _subtle => globalCrypto.subtle as JSObject;

/// A key pair in the browser's hands: only its public half is ever read, as a JWK.
class WebCryptoDeviceKey implements DeviceKey {
  WebCryptoDeviceKey(this._privateKey, this.publicJwk);

  final JSObject _privateKey;

  @override
  final Map<String, String> publicJwk;

  @override
  String get protection => DeviceKeyProtection.browser;

  @override
  Future<Uint8List> sign(Uint8List message) async {
    final algorithm = {
      'name': 'ECDSA',
      'hash': {'name': 'SHA-256'},
    }.jsify();
    final signature = await _subtle.callMethod<JSPromise<JSAny?>>('sign'.toJS, algorithm, _privateKey, message.toJS).toDart;
    return Uint8List.fromList((signature! as JSArrayBuffer).toDart.asUint8List());
  }
}

/// Device keys in IndexedDB, by tag. Beside each P-256 pair its record holds the second key: the ML-DSA-87 seed sealed
/// by an AES-256-GCM key that was made for it alone and can't be read out either.
class WebCryptoDeviceKeys implements DeviceKeyStore, SecondDeviceKeys {
  Future<web.IDBDatabase> _open() async {
    final request = globalIndexedDb.open(_database, 1);
    request.onupgradeneeded = ((web.Event _) {
      final db = request.result! as web.IDBDatabase;
      if (!db.objectStoreNames.contains(_store)) db.createObjectStore(_store);
    }).toJS;
    return await awaitRequest(request) as web.IDBDatabase;
  }

  Future<JSAny?> _run(String mode, web.IDBRequest Function(web.IDBObjectStore store) request) async {
    final db = await _open();
    try {
      final transaction = db.transaction(_store.toJS, mode);
      return await awaitRequest(request(transaction.objectStore(_store)));
    } finally {
      db.close();
    }
  }

  @override
  Future<DeviceKey> create(String tag) async {
    final algorithm = {'name': 'ECDSA', 'namedCurve': 'P-256'}.jsify();
    final pair =
        (await _subtle.callMethod<JSPromise<JSAny?>>('generateKey'.toJS, algorithm, false.toJS, ['sign', 'verify'].jsify()).toDart)!
            as JSObject;
    await _run('readwrite', (store) => store.put(pair, tag.toJS));
    return _readKey(pair);
  }

  @override
  Future<DeviceKey?> open(String tag) async {
    final pair = await _run('readonly', (store) => store.get(tag.toJS));
    if (!pair.isDefinedAndNotNull) return null;
    return _readKey(pair! as JSObject);
  }

  @override
  Future<void> delete(String tag) async {
    await _run('readwrite', (store) => store.delete(tag.toJS));
  }

  @override
  KmSecondKeyStore secondKey(String tag) => _WebCryptoSecondKey(this, tag);

  /// The record under [tag], or null when there is none.
  Future<JSObject?> _record(String tag) async {
    final record = await _run('readonly', (store) => store.get(tag.toJS));
    return record.isDefinedAndNotNull ? record! as JSObject : null;
  }

  /// Puts [second] in the record under [tag] unless one is there: the first saved wins. Read and written in one
  /// transaction, with nothing awaited between, which would end it.
  Future<void> _addSecond(String tag, JSObject second) async {
    final db = await _open();
    try {
      final transaction = db.transaction(_store.toJS, 'readwrite');
      final store = transaction.objectStore(_store);
      final done = Completer<void>();
      transaction.oncomplete = ((web.Event _) {
        if (!done.isCompleted) done.complete();
      }).toJS;
      final failed = ((web.Event _) {
        if (!done.isCompleted) done.completeError(StateError(transaction.error?.message ?? 'IndexedDB write failed'));
      }).toJS;
      transaction.onerror = failed;
      transaction.onabort = failed;
      final read = store.get(tag.toJS);
      read.onsuccess = ((web.Event _) {
        final record = read.result;
        if (!record.isDefinedAndNotNull) return;
        final kept = record! as JSObject;
        if (kept.getProperty<JSAny?>(_second.toJS).isDefinedAndNotNull) return;
        kept.setProperty(_second.toJS, second);
        store.put(kept, tag.toJS);
      }).toJS;
      await done.future;
    } finally {
      db.close();
    }
  }

  Future<DeviceKey> _readKey(JSObject pair) async {
    final publicKey = pair.getProperty<JSObject>('publicKey'.toJS);
    final jwk =
        (await _subtle.callMethod<JSPromise<JSAny?>>('exportKey'.toJS, 'jwk'.toJS, publicKey).toDart).dartify()! as Map<Object?, Object?>;
    return WebCryptoDeviceKey(pair.getProperty<JSObject>('privateKey'.toJS), {
      'kty': jwk['kty']! as String,
      'crv': jwk['crv']! as String,
      'x': jwk['x']! as String,
      'y': jwk['y']! as String,
    });
  }
}

/// The second key of the device key under one tag.
class _WebCryptoSecondKey implements KmSecondKeyStore {
  _WebCryptoSecondKey(this._keys, this._tag);

  final WebCryptoDeviceKeys _keys;
  final String _tag;

  @override
  Future<KmPqDeviceKey?> read() async {
    final JSObject? record;
    try {
      record = await _keys._record(_tag);
    } catch (error) {
      throw KmSecondKeyBusy('$error');
    }
    final held = record?.getProperty<JSAny?>(_second.toJS);
    if (!held.isDefinedAndNotNull) return null;
    return _unsealed(held! as JSObject);
  }

  @override
  Future<KmPqDeviceKey?> readOrMake() async {
    final record = await _keys._record(_tag);
    // Only beside the key it belongs to, and never in place of one that is there but doesn't open
    if (record == null) return null;
    if (record.getProperty<JSAny?>(_second.toJS).isDefinedAndNotNull) return read();
    final seed = KmSoftwarePqDeviceKey.newSeed();
    final JSObject sealed;
    try {
      sealed = await _sealed(seed);
    } finally {
      seed.fillRange(0, seed.length, 0);
    }
    await _keys._addSecond(_tag, sealed);
    // What is stored, which another may have saved first
    return read();
  }

  Future<JSObject> _sealed(Uint8List seed) async {
    final algorithm = {'name': 'AES-GCM', 'length': 256}.jsify();
    final key =
        (await _subtle.callMethod<JSPromise<JSAny?>>('generateKey'.toJS, algorithm, false.toJS, ['encrypt', 'decrypt'].jsify()).toDart)!
            as JSObject;
    final iv = randomBytes(12);
    // The JavaScript copy of the seed, which may not be [seed] itself: wiped once it is sealed
    final clear = seed.toJS;
    final sealed = await _subtle.callMethod<JSPromise<JSAny?>>('encrypt'.toJS, _gcm(iv.toJS), key, clear).toDart;
    clear.toDart.fillRange(0, clear.toDart.length, 0);
    return JSObject()
      ..setProperty('key'.toJS, key)
      ..setProperty('iv'.toJS, iv.toJS)
      ..setProperty('seed'.toJS, sealed);
  }

  /// The key [held] seals; null when it opens no more, which is for good.
  Future<KmPqDeviceKey?> _unsealed(JSObject held) async {
    try {
      final opened = await _subtle
          .callMethod<JSPromise<JSAny?>>(
            'decrypt'.toJS,
            _gcm(held.getProperty<JSAny>('iv'.toJS)),
            held.getProperty<JSObject>('key'.toJS),
            held.getProperty<JSAny>('seed'.toJS),
          )
          .toDart;
      final clear = (opened! as JSArrayBuffer).toDart.asUint8List();
      final seed = Uint8List.fromList(clear);
      clear.fillRange(0, clear.length, 0);
      return KmSoftwarePqDeviceKey(seed, protection: DeviceKeyProtection.browser);
    } catch (_) {
      return null;
    }
  }

  static JSObject _gcm(JSAny iv) => JSObject()
    ..setProperty('name'.toJS, 'AES-GCM'.toJS)
    ..setProperty('iv'.toJS, iv);
}

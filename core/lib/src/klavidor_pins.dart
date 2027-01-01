// What this browser saw of a Klavidor Server's sign-in the first time, and holds it to afterwards: the protocol an address signed
// in with, and the server's `sig2` identity key. Sealed in the vault under the key and in the form the phone uses, and kept
// across sign-out, so a server that answers for the address later with another key or the older protocol is refused. Nothing is
// dropped by itself: only on the person's word, after the server was restored from a backup or set up again.
import 'dart:typed_data';

import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmVaultValues;

const keyKlavidorPins = 'backmycodes_kemlock_pins';

class KlavidorPins {
  KlavidorPins(this.values, {this.flush});

  final KmVaultValues values;

  /// Writes what was saved to storage.
  final Future<void> Function()? flush;

  String _slot(Uri server, String email) => '${server.origin}|${email.trim().toLowerCase()}';

  Future<Map<String, Object?>> _read() async {
    final stored = await values.load(keyKlavidorPins);
    return stored is Map<String, Object?> ? Map<String, Object?>.of(stored) : <String, Object?>{};
  }

  Map<String, Object?> _section(Map<String, Object?> record, String name) {
    final section = record[name];
    return section is Map<String, Object?> ? Map<String, Object?>.of(section) : <String, Object?>{};
  }

  Future<void> _write(Map<String, Object?> record) async {
    await values.save(keyKlavidorPins, record);
    await flush?.call();
  }

  /// The highest sign-in protocol seen for [email] on [server].
  Future<int> minAuthProtocolVersion(Uri server, String email) async => switch (_section(await _read(), 'auth')[_slot(server, email)]) {
    final int version => version,
    _ => 1,
  };

  Future<void> pinAuthProtocolVersion(Uri server, String email, int version) async {
    if (version <= await minAuthProtocolVersion(server, email)) return;
    final record = await _read();
    record['auth'] = {..._section(record, 'auth'), _slot(server, email): version};
    await _write(record);
  }

  /// Forgets the protocol pin of the address [email] on each of [origins], on the person's word that the server was restored
  /// from a backup, and notes it as [restored] on [server].
  Future<void> forgetAuthProtocolVersion(Uri server, String email, Set<String> origins) async {
    final mail = email.trim().toLowerCase();
    final record = await _read();
    record['auth'] = _section(record, 'auth')..removeWhere((slot, _) => origins.any((origin) => slot == '$origin|$mail'));
    record['restored'] = {..._section(record, 'restored'), _slot(server, email): true};
    await _write(record);
  }

  /// Whether the person said [server] was restored and [email] has not signed in with its Secret Key since: a sign-in then
  /// also tries the password alone.
  Future<bool> restored(Uri server, String email) async => _section(await _read(), 'restored')[_slot(server, email)] == true;

  Future<void> clearRestored(Uri server, String email) async {
    final record = await _read();
    final entries = _section(record, 'restored');
    if (entries.remove(_slot(server, email)) == null) return;
    record['restored'] = entries;
    await _write(record);
  }

  /// [server]'s identity key as the first verified sign-in saw it, or null when none was seen.
  Future<Uint8List?> opaque2ServerKey(Uri server) async {
    final text = _section(await _read(), 'opaque2Key')[server.origin];
    if (text is! String) return null;
    try {
      return b64urlDecode(text);
    } on FormatException {
      return null;
    }
  }

  /// Forgets [server]'s identity key, on the person's word that it was set up again: the next sign-in pins the one it shows.
  Future<void> forgetOpaque2ServerKey(Uri server) async {
    final record = await _read();
    final keys = _section(record, 'opaque2Key');
    if (keys.remove(server.origin) == null) return;
    record['opaque2Key'] = keys;
    await _write(record);
  }

  /// Keeps [key] as [server]'s identity key. The first one stays: another is a changed identity, which a sign-in refuses.
  Future<void> pinOpaque2ServerKey(Uri server, Uint8List key) async {
    final record = await _read();
    final keys = _section(record, 'opaque2Key');
    if (keys.containsKey(server.origin)) return;
    keys[server.origin] = b64urlEncode(key);
    record['opaque2Key'] = keys;
    await _write(record);
  }
}

// The newest keys of each Klavidor account this browser has seen, so that a server can't hand it older ones: kept sealed in the
// vault, by account, where a sign-out leaves them (the core's km_marks.dart says what they are for).
import 'dart:typed_data';

import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmFlushedValues;
import 'package:klavidor_core/features/sync/klavidor/km_marks.dart';

const keyKlavidorMarks = 'backmycodes_kemlock_marks';

/// The last change of the record under way: each is a read, a change and a write of the whole of it, so they take turns, whichever
/// [SealedMarks] makes them.
Future<void> _last = Future<void>.value();

Future<void> _inTurn(Future<void> Function() change) {
  final next = _last.then((_) => change());
  _last = next.then<void>((_) {}, onError: (Object _) {});
  return next;
}

class SealedMarks implements KmMarks {
  SealedMarks(this.values);

  final KmFlushedValues values;

  Future<Map<String, Object?>> _read() async {
    final stored = await values.load(keyKlavidorMarks);
    return stored is Map<String, Object?> ? stored : const {};
  }

  Future<void> _write(Map<String, Object?> next) async {
    await values.save(keyKlavidorMarks, next);
    await values.flush();
  }

  static Map<String, Object?> _map(Object? value) => value is Map<String, Object?> ? value : const {};

  @override
  Future<KmKeyMark?> keyMark(String accountId) async {
    final mark = _map((await _read())['keys'])[accountId];
    // A record that doesn't read is not taken for "never seen": the throw stops the sign-in
    return mark == null ? null : KmKeyMark.fromJson(mark as Map<String, Object?>);
  }

  @override
  Future<void> saveKeyMark(String accountId, KmKeyMark mark) => _inTurn(() async {
    final all = await _read();
    await _write({
      ...all,
      'keys': {..._map(all['keys']), accountId: mark.toJson()},
    });
  });

  @override
  Future<bool> sawPrfWrap2(Uint8List credentialId) async {
    final seen = (await _read())['passkeys'];
    return seen is List && seen.contains(b64urlEncode(credentialId));
  }

  @override
  Future<void> notePrfWrap2(Uint8List credentialId) => _inTurn(() async {
    final all = await _read();
    final seen = all['passkeys'];
    final id = b64urlEncode(credentialId);
    if (seen is List && seen.contains(id)) return;
    await _write({
      ...all,
      'passkeys': [if (seen is List) ...seen, id],
    });
  });
}

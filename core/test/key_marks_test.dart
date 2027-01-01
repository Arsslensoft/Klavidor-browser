// The newest keys of an account are kept with the vault's sealed values, per account.
import 'dart:typed_data';

import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmFlushedValues;
import 'package:klavidor_core/features/sync/klavidor/km_marks.dart';
import 'package:klavidor_extension_core/src/key_marks.dart';
import 'package:test/test.dart';

class _Values implements KmFlushedValues {
  final stored = <String, Object?>{};
  var flushed = 0;

  @override
  Future<Object?> load(String key) async => stored[key];

  @override
  Future<void> save(String key, Object? value) async => stored[key] = value;

  @override
  void remove(String key) => stored.remove(key);

  @override
  Future<void> flush() async => flushed++;
}

void main() {
  test('keeps one mark an account, and the passkeys seen with a version 2 copy', () async {
    final values = _Values();
    final marks = SealedMarks(values);
    expect(await marks.keyMark('a'), isNull);
    await marks.saveKeyMark('a', const KmKeyMark(keyVersion: 3, fingerprint: '11111'));
    await marks.saveKeyMark('b', const KmKeyMark(keyVersion: 1, fingerprint: '22222'));
    await marks.notePrfWrap2(Uint8List.fromList([1, 2]));
    final again = SealedMarks(values);
    expect((await again.keyMark('a'))?.keyVersion, 3);
    expect((await again.keyMark('b'))?.fingerprint, '22222');
    expect(await again.sawPrfWrap2(Uint8List.fromList([1, 2])), isTrue);
    expect(await again.sawPrfWrap2(Uint8List.fromList([3])), isFalse);
    expect(values.flushed, greaterThan(0));
  });

  test('keeps every write made at once', () async {
    final values = _Values();
    await Future.wait([
      SealedMarks(values).saveKeyMark('a', const KmKeyMark(keyVersion: 1, fingerprint: '11111')),
      SealedMarks(values).saveKeyMark('b', const KmKeyMark(keyVersion: 2, fingerprint: '22222')),
      SealedMarks(values).notePrfWrap2(Uint8List.fromList([1])),
    ]);
    final marks = SealedMarks(values);
    expect((await marks.keyMark('a'))?.keyVersion, 1);
    expect((await marks.keyMark('b'))?.keyVersion, 2);
    expect(await marks.sawPrfWrap2(Uint8List.fromList([1])), isTrue);
  });
}

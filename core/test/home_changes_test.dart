// A server's new address is taken only after the person agreed to that very change.
import 'package:klavidor_core/features/sync/klavidor/km_failover.dart' show KmHomeChange;
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmFlushedValues;
import 'package:klavidor_extension_core/src/home_changes.dart';
import 'package:test/test.dart';

class _Values implements KmFlushedValues {
  final stored = <String, Object?>{};

  @override
  Future<Object?> load(String key) async => stored[key];

  @override
  Future<void> save(String key, Object? value) async => stored[key] = value;

  @override
  void remove(String key) => stored.remove(key);

  @override
  Future<void> flush() async {}
}

KmHomeChange _to(String address, {bool unbrokenChain = true}) => KmHomeChange(
  oldHome: Uri.parse('https://old.example'),
  newHome: Uri.parse(address),
  added: [Uri.parse(address)],
  epoch: 2,
  unbrokenChain: unbrokenChain,
);

void main() {
  test('asks first, and remembers either answer for that change alone', () async {
    final changes = HomeChanges(_Values());
    final change = _to('https://new.example');
    expect(await changes.agreed(change), isFalse);
    expect((await changes.pending())?['newHome'], 'https://new.example');
    expect(await changes.answer('another', agree: true), isFalse);
    expect(await changes.answer(change.key, agree: true), isTrue);
    expect(await changes.pending(), isNull);
    expect(await changes.agreed(change), isTrue);

    final other = _to('https://other.example');
    expect(await changes.agreed(other), isFalse);
    await changes.answer(other.key, agree: false);
    expect(await changes.agreed(other), isFalse);
    expect(await changes.pending(), isNull);
  });

  test('loses no answer to a question another run keeps at the same time', () async {
    final values = _Values();
    final change = _to('https://new.example');
    await HomeChanges(values).agreed(change);
    await Future.wait([HomeChanges(values).answer(change.key, agree: true), HomeChanges(values).agreed(_to('https://other.example'))]);
    expect(await HomeChanges(values).agreed(change), isTrue);
    expect((await HomeChanges(values).pending())?['newHome'], 'https://other.example');
  });

  test('keeps the word that an earlier change was missed', () async {
    final changes = HomeChanges(_Values());
    await changes.agreed(_to('https://new.example', unbrokenChain: false));
    expect((await changes.pending())?['unbrokenChain'], isFalse);
  });
}

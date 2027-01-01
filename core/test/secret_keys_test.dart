// The Secret Keys a browser holds: each change is a read and a write of one sealed record.
import 'dart:typed_data';

import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_extension_core/src/klavidor_pins.dart';
import 'package:klavidor_extension_core/src/secret_keys.dart';
import 'package:test/test.dart';

import 'klavidor_pins_test.dart' show Values;

/// Values that take a turn of the event loop to answer, as sealed storage does, and count what is written.
class _SlowValues extends Values {
  var writes = 0;

  @override
  Future<Object?> load(String key) => Future(() => super.load(key));

  @override
  Future<void> save(String key, Object? value) {
    writes++;
    return Future(() => super.save(key, value));
  }
}

void main() {
  final server = Uri.parse('https://kem.example.co');

  test('two changes made at once both stay', () async {
    final values = _SlowValues();
    KlavidorSecretKeys keys() => KlavidorSecretKeys(values, KlavidorPins(values));
    final first = KmSecretKeyV2.generate();
    final second = KmSecretKeyV2.generate();

    await Future.wait([
      keys().keep(server, 'u1', 'sam@example.co', first, keyVersion: 1),
      keys().keep(server, 'u2', 'mia@example.co', second, keyVersion: 3),
    ]);

    expect((await keys().forEmail(server, 'sam@example.co'))?.format(), first.format());
    expect((await keys().forEmail(server, 'mia@example.co'))?.format(), second.format());
    expect(await keys().secretKeyKeyVersion(server, 'u2'), 3);
    expect(await keys().minSecretKeyVersion(server, 'sam@example.co'), 2);
  });

  test('an address a change waits on is held to the key until the change is given up', () async {
    final values = Values();
    final keys = KlavidorSecretKeys(values, KlavidorPins(values));
    await keys.keep(server, 'u2', 'mia@example.co', KmSecretKeyV2.generate(), keyVersion: 1);

    await keys.awaitAddress(server, 'u1', 'new@example.co');
    expect(await keys.minSecretKeyVersion(server, 'new@example.co'), 2);
    expect(await keys.userFor(server, 'new@example.co'), 'u1');
    await keys.dropAddressChangePins(server, 'new@example.co');
    expect(await keys.minSecretKeyVersion(server, 'new@example.co'), 0);

    // An address another account signs in with here stays that account's
    await keys.awaitAddress(server, 'u1', 'mia@example.co');
    expect(await keys.userFor(server, 'mia@example.co'), 'u2');
    await keys.dropAddressChangePins(server, 'mia@example.co');
    expect(await keys.minSecretKeyVersion(server, 'mia@example.co'), 2);
  });

  test('a restored server drops only what a sign-in of that account requires', () async {
    final values = Values();
    final pins = KlavidorPins(values);
    final keys = KlavidorSecretKeys(values, pins);
    final key = KmSecretKeyV2.generate();
    final identity = Uint8List.fromList([1, 2, 3]);
    await keys.keep(server, 'u1', 'sam@example.co', key, keyVersion: 1);
    await keys.pinAuthProtocolVersion(server, 'sam@example.co', 2);
    await keys.pinAddressChange(server, 'sam@example.co', secretKeyVersion: 2, authProtocolVersion: 2);
    await keys.pinAuthProtocolVersion(server, 'mia@example.co', 2);
    await pins.pinOpaque2ServerKey(server, identity);
    expect(await pins.restored(server, 'sam@example.co'), isFalse);

    await keys.forgetServerProof(server, 'Sam@example.co');

    expect(await keys.minAuthProtocolVersion(server, 'sam@example.co'), 1);
    expect(await keys.minSecretKeyVersion(server, 'sam@example.co'), 0);
    expect(await keys.minAuthProtocolVersion(server, 'mia@example.co'), 2);
    expect(await pins.opaque2ServerKey(server), identity);
    expect((await keys.loadSecretKeyV2(server, 'u1'))?.format(), key.format());
    expect(await pins.restored(server, 'sam@example.co'), isTrue);
    await pins.clearRestored(server, 'sam@example.co');
    expect(await pins.restored(server, 'sam@example.co'), isFalse);
  });

  test('writes nothing when what is kept is so already', () async {
    final values = _SlowValues();
    final keys = KlavidorSecretKeys(values, KlavidorPins(values));
    final key = KmSecretKeyV2.generate();
    await keys.keep(server, 'u1', 'sam@example.co', key, keyVersion: 1);
    final written = values.writes;

    await keys.keep(server, 'u1', 'sam@example.co', key, keyVersion: 1);

    expect(values.writes, written);
  });

  test('what is kept for an account goes with it to the server’s new address', () async {
    final values = Values();
    final keys = KlavidorSecretKeys(values, KlavidorPins(values));
    final moved = Uri.parse('https://kem.example.org');
    final key = KmSecretKeyV2.generate();
    await keys.keep(server, 'u1', 'sam@example.co', key, keyVersion: 3);
    await keys.pinAuthProtocolVersion(server, 'sam@example.co', 2);

    await keys.move(server, moved, 'u1', 'sam@example.co');

    expect((await keys.forEmail(moved, 'sam@example.co'))?.format(), key.format());
    expect(await keys.secretKeyKeyVersion(moved, 'u1'), 3);
    expect(await keys.minSecretKeyVersion(moved, 'sam@example.co'), 2);
    expect(await keys.minAuthProtocolVersion(moved, 'sam@example.co'), 2);
    expect((await keys.forEmail(server, 'sam@example.co'))?.format(), key.format());
  });

  test('a key kept aside is never written over by the next one, and only so many are kept', () async {
    final values = Values();
    final keys = KlavidorSecretKeys(values, KlavidorPins(values));
    final made = [for (var i = 0; i < 5; i++) KmSecretKeyV2.generate()];
    Future<List<String>> kept() async => [for (final key in await keys.pendingKeys(server, 'sam@example.co')) key.format()];
    List<String> formats(List<int> which) => [for (final i in which) made[i].format()];

    await keys.keepPending(server, 'sam@example.co', made[0]);
    await keys.keepPending(server, 'sam@example.co', made[1]);
    await keys.keepPending(server, 'sam@example.co', made[1]);
    expect(await kept(), formats([1, 0]), reason: 'the newest first');

    await keys.dropPending(server, 'sam@example.co', only: made[1]);
    expect(await kept(), formats([0]));

    for (final key in made.skip(1)) {
      await keys.keepPending(server, 'sam@example.co', key);
    }
    expect(await kept(), formats([4, 3, 2, 1]));
    expect((await keys.pendingKey(server, 'sam@example.co'))?.format(), made[4].format());

    await keys.dropPending(server, 'sam@example.co');
    expect(await kept(), isEmpty);
  });

  test('forgets an account with everything kept for it', () async {
    final values = Values();
    final keys = KlavidorSecretKeys(values, KlavidorPins(values));
    final key = KmSecretKeyV2.generate();
    await keys.keepPending(server, 'sam@example.co', key);
    await keys.keep(server, 'u1', 'sam@example.co', key, keyVersion: 2);

    await keys.forget(server, 'u1');

    expect(await keys.forEmail(server, 'sam@example.co'), isNull);
    expect(await keys.pendingKey(server, 'sam@example.co'), isNull);
    expect(await keys.secretKeyKeyVersion(server, 'u1'), isNull);
  });
}

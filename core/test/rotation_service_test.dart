// Replacing the vault key through the service the page talks to, with the engine itself: however it is interrupted, the
// vault opens afterwards, and the person is told which kit and Secret Key are good.
@TestOn('vm')
@Timeout(Duration(minutes: 5))
library;

import 'dart:async';

import 'package:klavidor_core/crypto/account/secret_key.dart' show KmSecretKeyV2;
import 'package:klavidor_extension_core/src/account/vault_key_offer.dart' show noteOldPasskeyCopy;
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/sync_service.dart' show SealedValues;
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'rotation_server_kit.dart';

void main() {
  Map<String, Object?> resultOf(Map<String, Object?> state) => state['result']! as Map<String, Object?>;

  /// The replacement under way ends as done, and hands over what the person was [shown] again, unless it was [typedBack] in
  /// this very run.
  Future<void> finishes(RotationWorld world, Shown shown, {bool typedBack = false}) async {
    final result = resultOf(await world.ended());
    expect(result['stage'], 'done');
    expect((result['newKit'], result['newSecretKey']), (true, true));
    if (typedBack) {
      expect((result['kitPieces'], result['sheet']), (null, null));
      return;
    }
    expect(result['kitPieces'], shown.pieces);
    final sheet = result['sheet']! as Map<String, Object?>;
    expect(KmSecretKeyV2.parse(sheet['secretKey']! as String).bytes, shown.key.bytes);
  }

  test('a Secret Key whose writing got no answer is kept aside for the next sign-in', () async {
    final world = await RotationWorld.make(hasPassword: false);
    final key = (await world.call('secretKeyStart'))['secretKey']! as String;
    Future<Object?> add() => world.call('secretKeyAdd', {'lastGroup': key.split('-').last, 'proof': rotationCode});
    Future<String?> aside() async => (await world.core.sync.secretKeys().pendingKey(FakeKlavidorServer.url, 'sam@example.co'))?.format();
    world.server.loseSecretKeyCopy = true;

    await expectLater(add(), throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'secretKeyUnconfirmed')));
    expect(await aside(), key);

    world.server.loseSecretKeyCopy = false;
    await add();
    expect(await aside(), isNull);
    expect((await world.held()).keyVersion, 1);
  });

  test('a second try that is refused keeps the key an earlier one may have given the account', () async {
    final world = await RotationWorld.make(hasPassword: false);
    final key = (await world.call('secretKeyStart'))['secretKey']! as String;
    Future<Object?> add() => world.call('secretKeyAdd', {'lastGroup': key.split('-').last, 'proof': rotationCode});
    Future<List<String>> aside() async => [
      for (final kept in await world.core.sync.secretKeys().pendingKeys(FakeKlavidorServer.url, 'sam@example.co')) kept.format(),
    ];

    // Refused the first time it is sent: the account has nothing of it
    world.server.refuseSecretKeyCopy = true;
    await expectLater(add(), throwsA(isA<CoreFailure>()));
    expect(await aside(), isEmpty);

    world.server
      ..refuseSecretKeyCopy = false
      ..loseSecretKeyCopy = true;
    await expectLater(add(), throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'secretKeyUnconfirmed')));
    world.server
      ..loseSecretKeyCopy = false
      ..refuseSecretKeyCopy = true;
    await expectLater(add(), throwsA(isA<CoreFailure>()));
    expect(await aside(), [key]);
  });

  test('a kit the server may have kept is shown again, not replaced by another', () async {
    final world = await RotationWorld.make(hasPassword: false);
    final made = await world.call('kitMake');
    Future<Object?> keep() => world.call('kitKeep', {'piece': (made['pieces']! as List<Object?>).first});
    world.server.loseKit = true;

    await expectLater(keep(), throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'kitUnconfirmed')));
    await world.call('kitCancel');
    final again = await world.call('kitMake');
    expect((again['kitId'], again['pieces']), (made['kitId'], made['pieces']));

    world.server.loseKit = false;
    await keep();
    expect((await world.call('kitMake'))['kitId'], isNot(made['kitId']));
  });

  test('after an old passkey copy, a server that can’t replace everything is to be updated first', () async {
    final world = await RotationWorld.make(hasPassword: true);
    await noteOldPasskeyCopy(SealedValues(world.core.vault.vault, world.core.vault.session!), world.account.accountId, 1);

    final plan = await world.call('vaultKeyPlan');
    expect((plan['oldPasskeyCopy'], plan['replacesSafely'], plan['takesPasskeyCopies']), (true, false, false));

    world.server.features = [...world.server.features, 'prf-wrap-2'];
    final updated = await world.call('vaultKeyPlan');
    expect((updated['replacesSafely'], updated['takesPasskeyCopies']), (true, true));
  });

  for (final hasPassword in [true, false]) {
    final who = hasPassword ? 'with a password' : 'with no password';

    test('an install whose answer is lost is finished by the next start, $who', () async {
      final world = await RotationWorld.make(hasPassword: hasPassword);
      world.server.fault = InstallFault.lostAnswer;
      final shown = await world.replace();

      final unanswered = await world.ended();
      expect(unanswered['error'], 'unconfirmed');
      expect(unanswered.containsKey('destroy'), isFalse, reason: 'the server may have taken the new keys');
      expect(await world.pending(), isTrue);
      expect((await world.held()).keyVersion, 1);

      await world.restart();
      world.server.down = false;
      // The popup syncs as it opens, before the replacement is looked at
      await world.core.call('syncNow');
      expect((await world.call('vaultKeyState')).containsKey('destroy'), isFalse);
      expect((await world.call('vaultKeyPlan'))['pending'], isTrue);

      await world.resume();

      await finishes(world, shown);
      await world.expectInstalled(shown);
      await world.expectWorks(keyVersion: 2);
    });

    test('an install the server never got leaves the old keys working and what was shown void, $who', () async {
      final world = await RotationWorld.make(hasPassword: hasPassword);
      final record = world.server.passwordRecord;
      world.server.fault = InstallFault.lostRequest;
      await world.replace();
      expect((await world.ended())['error'], 'unconfirmed');

      await world.restart();
      await world.expectWorks(keyVersion: 1);
      expect(await world.pending(), isTrue);
      // Signing in again is told to keep both until it shows which work
      expect(await world.core.call('checkServer', ['${FakeKlavidorServer.url}']), {'ok': true, 'unsettled': true});

      // The server holds the old keys, so what was kept for this try opens nothing: the page says to destroy it
      expect(await world.call('vaultKeyAbandon', {'page': rotationPage}), {'outcome': 'unused'});

      expect(await world.pending(), isFalse);
      expect(world.server.installs, hasLength(1));
      expect(world.server.passwordRecord, record);
      expect(await world.heldSecretKey(), isNull);
      await world.expectWorks(keyVersion: 1);
    });
  }

  test('a lock with the sheet on screen drops the replacement, and says to destroy what was shown', () async {
    final world = await RotationWorld.make(hasPassword: true);
    await world.start();
    await world.sheet();

    await world.core.call('lock');
    await world.unlock();

    expect(world.server.installs, isEmpty);
    expect(await world.pending(), isFalse);
    expect(await world.call('vaultKeyState'), {'running': false, 'destroy': true});
    await world.expectWorks(keyVersion: 1);
    // Said until the person took note
    await world.restart();
    expect(await world.call('vaultKeyState'), {'running': false, 'destroy': true});
    expect(await world.call('vaultKeyState', {'seen': true}), {'running': false});
  });

  test('a lock while the install is on its way is finished after the unlock', () async {
    final world = await RotationWorld.make(hasPassword: true);
    final answered = world.server.holdInstall = Completer<void>();
    final shown = await world.replace();
    await world.until((state) => world.server.installs.isNotEmpty);

    // The lock waits for no server
    await world.core.call('lock').timeout(const Duration(seconds: 10));
    answered.complete();
    // The stopped run meets a locked vault
    await Future<void>.delayed(const Duration(seconds: 1));
    await world.unlock();

    expect((await world.call('vaultKeyState')).containsKey('destroy'), isFalse);
    expect(await world.pending(), isTrue, reason: 'a locked vault takes no key, so the new ones are still only kept aside');
    await world.resume();
    await finishes(world, shown);
    await world.expectInstalled(shown);
    await world.expectWorks(keyVersion: 2);
  });

  test('a worker stopped with the sheet on screen shows the same kit again before anything is installed', () async {
    final world = await RotationWorld.make(hasPassword: true);
    await world.start();
    final first = await world.sheet();

    await world.restart();

    expect(await world.call('vaultKeyState'), {'running': false});
    expect(await world.pending(), isTrue);
    expect(world.server.installs, isEmpty);
    await world.expectWorks(keyVersion: 1);

    await world.resume();
    final again = await world.sheet();
    expect(again.pieces, first.pieces);
    expect(again.key.bytes, first.key.bytes);
    await world.keep(again);

    await finishes(world, again, typedBack: true);
    await world.expectInstalled(again);
    await world.expectWorks(keyVersion: 2);
  });

  test('dropping a replacement the worker stopped at the sheet says to destroy what was shown', () async {
    final world = await RotationWorld.make(hasPassword: true);
    await world.start();
    await world.sheet();
    await world.restart();

    expect(await world.call('vaultKeyAbandon', {'page': rotationPage}), {'outcome': 'unused'});

    // Also to a page opened later
    await world.restart();
    expect(await world.call('vaultKeyState'), {'running': false, 'destroy': true});
    await world.expectWorks(keyVersion: 1);
  });

  test('a worker stopped after the sheet was kept installs those keys, without showing it again', () async {
    // With no password the proof is asked between the sheet and the install, where the worker stops
    final world = await RotationWorld.make(hasPassword: false);
    await world.start();
    final shown = await world.sheet();
    await world.keep(shown);
    await world.until((state) => state['ask'] == 'proof');

    await world.restart();

    expect(await world.pending(), isTrue);
    expect(world.server.installs, isEmpty);
    await world.resume();
    expect((await world.until((state) => state['ask'] != null))['ask'], 'proof', reason: 'the sheet was kept already');
    await world.proveByCode();
    await finishes(world, shown);
    await world.expectInstalled(shown);
    await world.expectWorks(keyVersion: 2);
  });

  for (final (name, version, taken) in [('from the same keys', 2, false), ('after this one', 3, true)]) {
    test('a replacement another device overtook $name is not installed over theirs', () async {
      final world = await RotationWorld.make(hasPassword: true);
      world.server.fault = InstallFault.lostRequest;
      await world.replace();
      expect((await world.ended())['error'], 'unconfirmed');
      final theirs = await rotationKeys(world.account.accountId, keyVersion: version, hasPassword: true);
      world.server
        ..keyVersion = version
        ..publicBundle = theirs.publicBundle.bytes;

      // On the server's word alone the new keys are neither installed nor dropped
      await world.resume();
      expect(resultOf(await world.ended())['stage'], 'signInNeeded');
      await expectLater(
        world.call('vaultKeyAbandon', {'page': rotationPage}),
        throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'unconfirmed')),
      );
      expect(await world.pending(), isTrue);

      // This browser signs in again and opens the keys in use
      await world.signedInAgain(theirs);
      await world.resume();

      final result = resultOf(await world.ended());
      expect(result['stage'], 'superseded');
      expect(result['mayHaveBeenInstalled'], taken);
      expect(result['kitPieces'], isNull);
      expect(result['sheet'], isNull);
      expect(await world.pending(), isFalse);
      expect(world.server.installs, hasLength(1));
      expect(world.server.keyVersion, version);
      expect((await world.held()).rootKey, theirs.rootKey);
      expect(await world.heldSecretKey(), isNull);
    });
  }
}

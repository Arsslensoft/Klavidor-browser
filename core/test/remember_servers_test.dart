// The servers that hold a copy of the vault are kept in the settings: the browser stops the extension's script whenever it is
// idle, and a home that is down can't be asked where the copies are.
@TestOn('vm')
library;

import 'dart:convert';

import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/encoding.dart' show b64urlEncode;
import 'package:klavidor_core/crypto/account/keys.dart' show newRootKey;
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_models.dart';
import 'package:klavidor_core/features/sync/klavidor/km_session.dart';
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/platform.dart' show CoreData;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'support.dart';

const password = 'correct horse battery staple';

void main() {
  test('a copy the home names is known after the extension starts again', () async {
    final kx1 = await Kx1.generate();
    final sig1 = await Sig1.generate();
    final account = KmAccount(
      accountId: newUuid(),
      keyVersion: 1,
      rootKey: newRootKey(),
      kx1PrivateKey: kx1.privateKey,
      sig1PrivateKey: sig1.privateKey,
      kx1PublicKey: kx1.publicKey,
      sig1PublicKey: sig1.publicKey,
    );
    final home = '${FakeKlavidorServer.url}';
    const copy = 'https://copy.example.com';
    Map<String, Object?> entry(String address, String role, List<int> key) => {
      'serverId': newUuid(),
      'address': address,
      'identityKey': b64urlEncode(key),
      'role': role,
    };
    final server = FakeKlavidorServer(userId: account.accountId)
      ..checkTokens = false
      ..publicBundle = account.publicBundle.bytes
      ..vaults = [
        {
          'vault': 'user:${account.accountId}',
          'epoch': 1,
          'servers': [entry(home, 'home', (await Sig1.generate()).publicKey), entry(copy, 'replica', (await Sig1.generate()).publicKey)],
          'promotion': null,
        },
      ];
    final platform = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
    final data = CoreData(publicSuffixList: smallSuffixList);
    final core = await CoreService.start(platform, data);
    await core.call('createVault', [password]);
    final tag = deviceKeyTags(core.vault.registry.active).first;
    await core.vault.platform.deviceKeys.create(tag);
    final values = SealedValues(core.vault.vault, core.vault.session!);
    await values.save(
      keyKlavidorSession,
      KmSession(
        userId: account.accountId,
        deviceId: FakeKlavidorServer.deviceId,
        tokens: KmTokens(
          access: server.issueTokens('jkt')['accessToken']! as String,
          refresh: 'refresh',
          accessExpiresAt: 1 << 50,
          refreshExpiresAt: 1 << 50,
        ),
        deviceKey: {'protection': 'browser', 'tag': tag},
      ).toJson(),
    );
    await values.save(keyKlavidorAccount, account.toJson());
    await core.sync.saveSyncSettings(
      core.sync.syncSettings.copyWith(
        klavidor: KlavidorTarget(
          accountId: account.accountId,
          email: 'sam@example.co',
          servers: [KlavidorServer(url: home, role: KlavidorServer.home)],
          deviceId: FakeKlavidorServer.deviceId,
          matching: true,
        ),
      ),
    );

    await core.sync.syncNow();
    await pumpEventQueue();

    // An address this browser doesn't know waits for the person, whoever names it
    expect([for (final server in core.sync.klavidorTarget!.servers) server.url], [home]);
    final asked = ((await core.call('syncNow'))! as Map<String, Object?>)['homeChange']! as Map<String, Object?>;
    expect(asked['added'], [copy]);
    await core.call('answerHomeChange', [asked['key']! as String, true]);
    await pumpEventQueue();

    final again = await CoreService.start(platform, data);
    await again.call('unlock', [password]);
    final target = again.sync.klavidorTarget!;
    expect(
      [for (final server in target.servers) '${server.role} ${server.url}'],
      ['home $home', 'replica $copy'],
      reason: jsonEncode(target.toJson()),
    );
    expect(target.homeEpoch, 1);
    // What the list doesn't say stays as it was
    expect(target.matching, isTrue);
    expect(target.email, 'sam@example.co');
  });
}

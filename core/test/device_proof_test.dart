@TestOn('vm')
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/crypto/account/keys.dart' show newRootKey;
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/crypto/ml_dsa_provider.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_device_proof.dart';
import 'package:klavidor_core/features/sync/klavidor/km_models.dart';
import 'package:klavidor_core/features/sync/klavidor/km_session.dart';
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/platform.dart' show CoreData, CorePlatform, SecondDeviceKeys;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'support.dart';

const password = 'correct horse battery staple';

/// Device keys that keep a second key beside each, as the browser's records do.
class _SecondKeys extends FakeDeviceKeys implements SecondDeviceKeys {
  final seconds = <String, Uint8List>{};

  /// A key of its own each time, as the browser's store opens one: core wipes it after a request.
  KmPqDeviceKey? held(String tag) {
    final seed = seconds[tag];
    return seed == null ? null : KmSoftwarePqDeviceKey(Uint8List.fromList(seed), protection: 'browser');
  }

  var made = 0;

  @override
  KmSecondKeyStore secondKey(String tag) => _Store(this, tag);

  @override
  Future<void> delete(String tag) {
    seconds.remove(tag);
    return super.delete(tag);
  }
}

class _Store implements KmSecondKeyStore {
  _Store(this.keys, this.tag);

  final _SecondKeys keys;
  final String tag;

  @override
  Future<KmPqDeviceKey?> read() async => keys.held(tag);

  @override
  Future<KmPqDeviceKey?> readOrMake() async {
    keys.seconds[tag] ??= () {
      keys.made++;
      return KmSoftwarePqDeviceKey.newSeed();
    }();
    return keys.held(tag);
  }
}

void main() {
  test('the extension names everything it supports', () {
    expect(extensionClientFeatures, ['opaque2', 'passkey-mldsa', kmDeviceProofFeature]);
  });

  test('a renewal signs with the second key, and a lost one stops before anything is sent', () async {
    final kx1 = await Kx1.generate();
    final sig1 = await Sig1.generate();
    final account = KmAccount(
      accountId: '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
      keyVersion: 1,
      rootKey: newRootKey(),
      kx1PrivateKey: kx1.privateKey,
      sig1PrivateKey: sig1.privateKey,
      kx1PublicKey: kx1.publicKey,
      sig1PublicKey: sig1.publicKey,
    );
    final server = FakeKlavidorServer(userId: account.accountId)
      ..checkTokens = false
      ..publicBundle = account.publicBundle.bytes;
    server.features = [...server.features, kmDeviceProofFeature];
    final renewals = <http.Request>[];
    server.respond = (request) async {
      if (!request.url.path.endsWith('/auth/token')) return server.handle(request);
      renewals.add(request);
      return http.Response(jsonEncode(server.issueTokens('jkt')), 200, headers: {'content-type': 'application/json'});
    };

    final fake = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
    final keys = _SecondKeys();
    final core = await CoreService.start(
      CorePlatform(
        storage: fake.storage,
        clientFor: fake.clientFor,
        deviceKeys: keys,
        browserAuth: fake.browserAuth,
        browser: fake.browser,
        sessionKey: fake.sessionKey,
        version: fake.version,
        clock: fake.clock,
      ),
      CoreData(publicSuffixList: smallSuffixList),
    );
    await core.call('createVault', [password]);
    final tag = deviceKeyTags(core.vault.registry.active).first;
    await keys.create(tag);
    final values = SealedValues(core.vault.vault, core.vault.session!);
    final refresh = Uint8List.fromList(List.filled(32, 9));
    KmSession session(Map<String, Object?> extra) => KmSession(
      userId: account.accountId,
      deviceId: FakeKlavidorServer.deviceId,
      tokens: KmTokens(access: 'old', refresh: b64urlEncode(refresh), accessExpiresAt: 0, refreshExpiresAt: 1 << 50),
      deviceKey: {'protection': 'browser', 'tag': tag},
      extra: extra,
    );
    await values.save(keyKlavidorSession, session(const {}).toJson());
    await values.save(keyKlavidorAccount, account.toJson());
    await core.sync.saveSyncSettings(
      core.sync.syncSettings.copyWith(
        klavidor: KlavidorTarget(
          accountId: account.accountId,
          email: 'sam@example.co',
          servers: [KlavidorServer(url: '${FakeKlavidorServer.url}', role: KlavidorServer.home)],
          deviceId: FakeKlavidorServer.deviceId,
        ),
      ),
    );

    await core.call('syncNow');

    final body = jsonDecode(renewals.single.body) as Map<String, Object?>;
    final proof = body['deviceProof']! as Map<String, Object?>;
    final publicKey = b64urlDecode(proof['publicKey']! as String);
    expect(publicKey, await keys.held(tag)!.publicKey());
    final message = kmDeviceProofMessage(KmDeviceProofPurpose.refresh, renewals.single.headers['DPoP']!, refresh);
    expect(mlDsa.verify(MlDsaLevel.l87, publicKey, message, b64urlDecode(proof['signature']! as String)), isTrue);
    final saved = KmSession.fromJson((await values.load(keyKlavidorSession))! as Map<String, Object?>);
    expect(saved.extra[kmSecondKeyMember], kmSecondKeyHash(publicKey));

    // A server that refuses the signature: a sign-in is offered, and the session stays
    await values.save(keyKlavidorSession, session({kmSecondKeyMember: kmSecondKeyHash(publicKey)}).toJson());
    server.respond = (request) async {
      if (!request.url.path.endsWith('/auth/token')) return server.handle(request);
      return http.Response(
        jsonEncode({'type': 'urn:kemlock:problem:device-proof-invalid'}),
        401,
        headers: {'content-type': 'application/json'},
      );
    };
    final refused = (await core.call('syncNow'))! as Map<String, Object?>;
    expect(refused['problem'], 'deviceKeyRefused');
    expect(await values.load(keyKlavidorSession), isNotNull);

    server.respond = (request) async {
      if (!request.url.path.endsWith('/auth/token')) return server.handle(request);
      renewals.add(request);
      return server.handle(request);
    };
    keys.seconds.clear();
    await values.save(keyKlavidorSession, session({kmSecondKeyMember: kmSecondKeyHash(publicKey)}).toJson());
    await core.call('syncNow');

    expect(renewals, hasLength(1));
    expect(keys.made, 1);
  });
}

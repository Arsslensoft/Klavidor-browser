// Replacing the vault key is offered after an old passkey copy opened the vault, or a Secret Key was added, until it was done.
import 'package:klavidor_core/features/sync/klavidor/km_api.dart';
import 'package:klavidor_extension_core/src/account/vault_key_offer.dart';
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'klavidor_pins_test.dart' show Values;

void main() {
  test('is offered for that account until its key was replaced', () async {
    final values = Values();
    expect(await vaultKeyOffer(values, 'a', 1), isNull);

    await noteSecretKeyAdded(values, 'a', 1);
    expect(await vaultKeyOffer(values, 'a', 1), 'secretKeyAdded');
    expect(await vaultKeyOffer(values, 'b', 1), isNull);
    expect(await vaultKeyOffer(values, 'a', 2), isNull);

    await noteOldPasskeyCopy(values, 'a', 1);
    expect(await vaultKeyOffer(values, 'a', 1), 'oldCopy');
    expect(await vaultKeyOffer(values, 'a', 2), isNull);
  });

  test('the server can replace it safely only with all three of the features it takes', () async {
    final server = FakeKlavidorServer(userId: 'a');
    Future<bool> safely() => serverReplacesSafely(KmApi(server.client), FakeKlavidorServer.url);
    const needed = ['rotation-2', 'secret-key', 'prf-wrap-2'];
    final released = server.features;

    expect(await safely(), isFalse);
    for (final missing in needed) {
      server.features = [...released, ...needed.where((feature) => feature != missing)];
      expect(await safely(), isFalse, reason: 'without $missing');
    }
    server.features = [...released, ...needed];
    expect(await safely(), isTrue);
  });
}

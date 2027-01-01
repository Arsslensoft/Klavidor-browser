// The browser stops the extension's script whenever it is idle, and the next one reads only what is stored under the app's own
// prefix: a value kept under another name is gone for it.
@TestOn('vm')
library;

import 'dart:io';

import 'package:klavidor_extension_core/src/account/vault_key_offer.dart' show oldPasskeyCopyKey, secretKeyAddedKey;
import 'package:klavidor_extension_core/src/spaces_service.dart' show keySpaceDrops, keySpacesOlder;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

void main() {
  test('what is noted for later is there for a new worker', () async {
    final area = MemoryArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    const keys = [keySpacesOlder, keySpaceDrops, oldPasskeyCopyKey, secretKeyAddedKey];
    for (final key in keys) {
      await core.vault.vault.saveEncryptedValue(key, ['kept'], core.vault.session!);
    }
    await core.vault.store.flush();

    final again = await startCore(area);
    await again.call('unlock', [password]);
    for (final key in keys) {
      expect(await again.vault.vault.loadEncryptedValue(key, again.vault.session!), ['kept'], reason: key);
    }
  });

  test('what was left under the two names without the prefix goes at the next unlock', () async {
    final area = MemoryArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    await core.vault.store.flush();
    final old = [
      for (final key in [keySpacesOlder, keySpaceDrops]) key.replaceFirst('backmycodes_', ''),
    ];
    for (final key in old) {
      await area.write(key, 'sealed');
    }

    final again = await startCore(area);
    await again.call('unlock', [password]);

    expect(area.values.keys.where(old.contains), isEmpty);
  });

  // The names that are private to their file are held to the same here
  test('no value is named without the prefix a new worker reads', () {
    final unprefixed = RegExp("'kemlock_[a-z0-9_]+'");
    expect([
      for (final file in Directory('lib').listSync(recursive: true).whereType<File>())
        if (file.path.endsWith('.dart'))
          for (final match in unprefixed.allMatches(file.readAsStringSync())) '${file.path}: ${match[0]}',
    ], isEmpty);
  });
}

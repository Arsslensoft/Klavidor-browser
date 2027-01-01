// The Secret Keys this browser holds, and the version each address has been seen with: sealed in the open vault beside the
// sign-in pins, and kept across sign-out, so an account that was opened here with its key is never tried with the password
// alone afterwards. They go into no export, no transfer and no log.
import 'dart:math' show max;

import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmVaultValues;
import 'package:klavidor_core/features/sync/klavidor/km_secret_key_store.dart';

import 'klavidor_pins.dart';

const keyKlavidorSecretKeys = 'backmycodes_kemlock_secret_keys';

/// The last change of the record under way: each is a read, a change and a write of the whole of it, so they take turns,
/// whichever store makes them.
Future<void> _last = Future<void>.value();

class KlavidorSecretKeys implements KmSecretKeyStore {
  KlavidorSecretKeys(this.values, this.pins, {this.flush});

  final KmVaultValues values;

  /// The sign-in protocol's pins, kept beside.
  final KlavidorPins pins;

  /// Writes what was saved to storage.
  final Future<void> Function()? flush;

  String _account(Uri server, String userId) => '${server.origin}|$userId';
  String _address(Uri server, String email) => '${server.origin}|${email.trim().toLowerCase()}';

  Future<Map<String, Object?>> _section(String name) async {
    final stored = await values.load(keyKlavidorSecretKeys);
    final section = stored is Map<String, Object?> ? stored[name] : null;
    return section is Map<String, Object?> ? Map<String, Object?>.of(section) : <String, Object?>{};
  }

  /// Sets [slot] of the section [name] to [value], or takes it out when [value] is null. Nothing is written when it is so
  /// already.
  Future<void> _set(String name, String slot, Object? value) {
    final next = _last.then((_) async {
      final section = await _section(name);
      if (section[slot] == value) return;
      if (value == null) {
        section.remove(slot);
      } else {
        section[slot] = value;
      }
      final stored = await values.load(keyKlavidorSecretKeys);
      await values.save(keyKlavidorSecretKeys, {if (stored is Map<String, Object?>) ...stored, name: section});
      await flush?.call();
    });
    _last = next.then<void>((_) {}, onError: (Object _) {});
    return next;
  }

  @override
  Future<KmSecretKey?> loadSecretKey(Uri server, String userId) async {
    final text = (await _section('v1'))[_account(server, userId)];
    return text is String ? KmSecretKey.parse(text) : null;
  }

  @override
  Future<void> saveSecretKey(Uri server, String userId, KmSecretKey key) => _set('v1', _account(server, userId), key.format());

  @override
  Future<void> deleteSecretKey(Uri server, String userId) => _set('v1', _account(server, userId), null);

  @override
  Future<KmSecretKeyV2?> loadSecretKeyV2(Uri server, String userId) async {
    final text = (await _section('v2'))[_account(server, userId)];
    return text is String ? KmSecretKeyV2.parse(text) : null;
  }

  @override
  Future<void> saveSecretKeyV2(Uri server, String userId, KmSecretKeyV2 key) => _set('v2', _account(server, userId), key.format());

  @override
  Future<void> deleteSecretKeyV2(Uri server, String userId) async {
    await _set('v2', _account(server, userId), null);
    await _set('keyVersions', _account(server, userId), null);
  }

  @override
  Future<int?> secretKeyKeyVersion(Uri server, String userId) async => switch ((await _section('keyVersions'))[_account(server, userId)]) {
    final int version => version,
    _ => null,
  };

  @override
  Future<void> saveSecretKeyKeyVersion(Uri server, String userId, int keyVersion) =>
      _set('keyVersions', _account(server, userId), keyVersion);

  Future<int> _ownPin(Uri server, String email) async => switch ((await _section('pins'))[_address(server, email)]) {
    final int version => version,
    _ => 0,
  };

  Future<int> _changePin(Uri server, String email, String name) async {
    final kept = (await _section('changePins'))[_address(server, email)];
    final version = kept is Map<String, Object?> ? kept[name] : null;
    return version is int ? version : 0;
  }

  @override
  Future<int> minSecretKeyVersion(Uri server, String email) async =>
      max(await _ownPin(server, email), await _changePin(server, email, 'secretKey'));

  @override
  Future<void> pinSecretKeyVersion(Uri server, String email, int version) async {
    if (version <= await _ownPin(server, email)) return;
    await _set('pins', _address(server, email), version);
  }

  @override
  Future<int> minAuthProtocolVersion(Uri server, String email) async =>
      max(await pins.minAuthProtocolVersion(server, email), await _changePin(server, email, 'authProtocol'));

  @override
  Future<void> pinAuthProtocolVersion(Uri server, String email, int version) => pins.pinAuthProtocolVersion(server, email, version);

  @override
  Future<void> pinAddressChange(Uri server, String email, {required int secretKeyVersion, required int authProtocolVersion}) =>
      _set('changePins', _address(server, email), {'secretKey': secretKeyVersion, 'authProtocol': authProtocolVersion});

  @override
  Future<void> dropAddressChangePins(Uri server, String email) => _set('changePins', _address(server, email), null);

  /// Drops what a sign-in of [email] at [server] is required to be, for a person who said the server was restored from a
  /// backup: the protocol pin and the Secret Key version pin, those waiting on a change of address too, and those of the
  /// same account at its other addresses, which [move] would bring back. The keys stay.
  Future<void> forgetServerProof(Uri server, String email) async {
    final mail = email.trim().toLowerCase();
    final origins = {server.origin};
    final users = await _section('users');
    final userId = users[_address(server, email)];
    if (userId != null) {
      for (final MapEntry(:key, :value) in users.entries) {
        if (value == userId && key.endsWith('|$mail')) origins.add(key.substring(0, key.lastIndexOf('|')));
      }
    }
    for (final origin in origins) {
      await _set('pins', '$origin|$mail', null);
      await _set('changePins', '$origin|$mail', null);
    }
    await pins.forgetAuthProtocolVersion(server, email, origins);
  }

  /// Notes that a change of [userId] to the address [email] waits to be confirmed: its key is found by that address, and
  /// the password alone isn't tried for it, until the change is given up. An address another account signs in with here
  /// is left to it.
  Future<void> awaitAddress(Uri server, String userId, String email, {int authProtocolVersion = 1}) async {
    if (await userFor(server, email) == null) await alias(server, email, userId);
    await pinAddressChange(server, email, secretKeyVersion: 2, authProtocolVersion: authProtocolVersion);
  }

  /// Keeps [key] as the key of the account [userId], which signs in as [email]. [keyVersion] is the account's key version
  /// the key was proved at.
  Future<void> keep(Uri server, String userId, String email, KmSecretKeyV2 key, {int? keyVersion}) async {
    await saveSecretKeyV2(server, userId, key);
    if (keyVersion != null) await saveSecretKeyKeyVersion(server, userId, keyVersion);
    await note(server, userId, email);
  }

  /// Notes that the key kept for [userId] is the one of [email]: it is found by that address, which is from now on never
  /// tried with the password alone.
  Future<void> note(Uri server, String userId, String email) async {
    if (email.trim().isEmpty) return;
    await alias(server, email, userId);
    await pinSecretKeyVersion(server, email, 2);
  }

  /// Notes that [email] names the account [userId], so its key is found by that address too.
  Future<void> alias(Uri server, String email, String userId) async {
    if (email.trim().isEmpty) return;
    await _set('users', _address(server, email), userId);
  }

  /// The account that signs in as [email], as far as this browser knows. With no address (a passkey says who signs in), the
  /// one account of [server] whose key is held, when there is just one.
  Future<String?> userFor(Uri server, String email) async {
    if (email.trim().isEmpty) {
      final held = [
        for (final MapEntry(:key, :value) in (await _section('v2')).entries)
          if (key.startsWith('${server.origin}|') && value is String) key.substring(server.origin.length + 1),
      ];
      return held.length == 1 ? held.single : null;
    }
    final userId = (await _section('users'))[_address(server, email)];
    return userId is String ? userId : null;
  }

  /// The key held for the account that signs in as [email] ([userFor]).
  Future<KmSecretKeyV2?> forEmail(Uri server, String email) async {
    final userId = await userFor(server, email);
    return userId == null ? null : loadSecretKeyV2(server, userId);
  }

  // ─── Keys kept aside ──────────────────────────────────────────────────

  /// How many keys are kept aside for one address; past it the oldest goes.
  static const _maxPending = 4;

  /// The Secret Keys a write may have given the account that signs in as [email], the newest first: each is kept from
  /// before its request until a sign-in proved a key for the address.
  Future<List<KmSecretKeyV2>> pendingKeys(Uri server, String email) async => [
    for (final text in (await _pendingTexts(server, email)).reversed) KmSecretKeyV2.parse(text),
  ];

  /// The newest of [pendingKeys].
  Future<KmSecretKeyV2?> pendingKey(Uri server, String email) async {
    final texts = await _pendingTexts(server, email);
    return texts.isEmpty ? null : KmSecretKeyV2.parse(texts.last);
  }

  Future<List<String>> _pendingTexts(Uri server, String email) async {
    if (email.trim().isEmpty) return const [];
    final kept = (await _section('pending'))[_address(server, email)];
    // One key alone is kept as a text
    return switch (kept) {
      final String text => [text],
      final List<Object?> texts => texts.whereType<String>().toList(),
      _ => const [],
    };
  }

  /// Keeps [key] aside, beside any made before for this address: none is written over.
  Future<void> keepPending(Uri server, String email, KmSecretKeyV2 key) async {
    final text = key.format();
    final texts = [...(await _pendingTexts(server, email)).where((kept) => kept != text), text];
    await _setPending(server, email, texts.length > _maxPending ? texts.sublist(texts.length - _maxPending) : texts);
  }

  /// Forgets the keys kept aside for [email], or [only] that one.
  Future<void> dropPending(Uri server, String email, {KmSecretKeyV2? only}) async {
    final text = only?.format();
    await _setPending(server, email, text == null ? const [] : [...(await _pendingTexts(server, email)).where((kept) => kept != text)]);
  }

  Future<void> _setPending(Uri server, String email, List<String> texts) => _set('pending', _address(server, email), switch (texts) {
    [] => null,
    [final only] => only,
    _ => texts,
  });

  /// Takes what is kept for the account [userId], which signs in as [email], along to the address [to] its server now
  /// answers at: its keys, and what its addresses are held to. What [from] holds stays, and a key proved at a higher
  /// version at [to] is not replaced.
  Future<void> move(Uri from, Uri to, String userId, String email) async {
    if (from.origin == to.origin) return;
    final key = await loadSecretKeyV2(from, userId);
    final version = await secretKeyKeyVersion(from, userId);
    if (key != null && (await loadSecretKeyV2(to, userId) == null || (version ?? 0) > (await secretKeyKeyVersion(to, userId) ?? 0))) {
      await saveSecretKeyV2(to, userId, key);
      if (version != null) await saveSecretKeyKeyVersion(to, userId, version);
    }
    final older = await loadSecretKey(from, userId);
    if (older != null && await loadSecretKey(to, userId) == null) await saveSecretKey(to, userId, older);
    final emails = {
      email.trim().toLowerCase(),
      for (final MapEntry(:key, :value) in (await _section('users')).entries)
        if (key.startsWith('${from.origin}|') && value == userId) key.substring(from.origin.length + 1),
    }..remove('');
    for (final email in emails) {
      final there = await userFor(to, email);
      if (there != null && there != userId) continue;
      await alias(to, email, userId);
      await pinSecretKeyVersion(to, email, await _ownPin(from, email));
      await pinAuthProtocolVersion(to, email, await pins.minAuthProtocolVersion(from, email));
      final change = (await _section('changePins'))[_address(from, email)];
      if (change != null && (await _section('changePins'))[_address(to, email)] == null) {
        await _set('changePins', _address(to, email), change);
      }
      // Oldest first, so that the newest stays the newest
      if ((await _pendingTexts(to, email)).isEmpty) {
        for (final text in await _pendingTexts(from, email)) {
          await keepPending(to, email, KmSecretKeyV2.parse(text));
        }
      }
    }
  }

  /// Forgets the key of an account that is gone.
  Future<void> forget(Uri server, String userId) async {
    await deleteSecretKeyV2(server, userId);
    final users = await _section('users');
    for (final MapEntry(:key, :value) in users.entries) {
      if (key.startsWith('${server.origin}|') && value == userId) {
        await _set('users', key, null);
        await _set('pending', key, null);
      }
    }
  }
}

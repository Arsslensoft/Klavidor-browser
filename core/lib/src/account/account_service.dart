// The account's own calls as the TypeScript side makes them: one `account` call with an `op` and its arguments (src/shared/account.ts
// holds the list and validates each before it gets here), answered with JSON. Every op that needs the server runs through the Klavidor
// host's connection (`KmHost.withAccount`), which renews the access token, seals each new session before it is used, and wipes the
// account's keys when the call ends.
import 'dart:typed_data';

import 'package:klavidor_core/crypto/account/encoding.dart' show MalformedException, b64urlDecode;
import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/features/sync/klavidor/km_fresh_proof.dart';
import 'package:klavidor_core/features/sync/klavidor/km_models.dart' show KlavidorTarget;
import 'package:klavidor_core/features/sync/klavidor/km_phrase.dart' show approvalWordCompletions;
import 'package:klavidor_core/features/sync/klavidor/km_signed_writes.dart';

import '../failure.dart';
import '../new_password.dart';
import '../sync_service.dart';
import '../vault_service.dart';
import 'account_context.dart';
import 'breach.dart';
import 'credentials.dart';
import 'devices.dart';
import 'emergency.dart';
import 'kit.dart';
import 'kit_service.dart';
import 'rotation_service.dart';
import 'sheet.dart';
import 'two_step.dart';
import 'vault_key_offer.dart';
import 'webauthn.dart';

class AccountService {
  AccountService(this._sync, this._vault);

  final SyncService _sync;
  final VaultService _vault;

  /// A kit made and not kept: its pieces were shown once, and it is sent to the server when one is typed back.
  MadeKit? _kit;

  /// The account whose server may have taken [_kit]: that kit isn't given up for another while its record doesn't name it
  String? _kitUnsettled;

  /// Replacing the vault key (rotation_service.dart).
  late final _rotation = RotationService(_sync, _vault, (action) => _withAccount(action));

  /// What has to end while the vault can still be written, before it locks.
  Future<void> settle() => _rotation.settle();

  /// Forgets what is held between calls, when the vault locks.
  void unload() {
    _kit = null;
    _kitUnsettled = null;
    _rotation.unload();
  }

  /// Answers one op, or throws a [CoreFailure] whose code the pages read.
  Future<Object?> call(Map<String, Object?> request) async {
    final op = request['op'];
    if (op is! String) throw const CoreFailure(CoreFailure.invalid, 'no op');
    _vault.requireSession();
    try {
      return await _dispatch(op, request);
    } catch (error) {
      final failure = accountFailure(error);
      if (identical(failure, error)) rethrow;
      throw failure;
    }
  }

  String _text(Map<String, Object?> args, String name) {
    final value = args[name];
    if (value is! String) throw CoreFailure(CoreFailure.invalid, '$name is not text');
    return value;
  }

  /// A bool argument, [fallback] when it is absent.
  bool _flag(Map<String, Object?> args, String name, {required bool fallback}) {
    final value = args[name];
    if (value == null) return fallback;
    if (value is! bool) throw CoreFailure(CoreFailure.invalid, '$name is not true or false');
    return value;
  }

  List<String> _strings(Map<String, Object?> args, String name) => [
    if (args[name] case final List<Object?> values)
      for (final value in values)
        if (value is String) value,
  ];

  String? _optional(Map<String, Object?> args, String name) {
    final value = args[name];
    if (value == null) return null;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, '$name is not text');
    return value;
  }

  int _number(Map<String, Object?> args, String name) {
    final value = args[name];
    if (value is! int) throw CoreFailure(CoreFailure.invalid, '$name is not a number');
    return value;
  }

  /// Runs [run] with the open account over the connection to the server in use.
  Future<T> _withAccount<T>(Future<T> Function(AccountContext c) run) {
    final host = _sync.klavidorHost();
    final target = _sync.klavidorTarget ?? (throw const CoreFailure('notKlavidor', 'the vault does not sync with Klavidor Server'));
    final words = CoreDataAccess(_vault).approvalWords;
    final pins = _sync.klavidorPins();
    final keys = _sync.secretKeys();
    return host.withAccount(target, (connection, account) async {
      // Kept under the server in use, else under the home
      var keptUnder = connection.server;
      var held = await keys.loadSecretKeyV2(keptUnder, account.accountId);
      if (held == null && target.servers.isNotEmpty) {
        keptUnder = Uri.parse(target.servers.first.url);
        held = await keys.loadSecretKeyV2(keptUnder, account.accountId);
      }
      final keptAt = held == null ? null : await keys.secretKeyKeyVersion(keptUnder, account.accountId);
      // The key kept at a sign-in, else the one the vault's own server list carries
      final pinned =
          await pins.opaque2ServerKey(connection.server) ??
          (target.servers.isEmpty ? null : await pins.opaque2ServerKey(Uri.parse(target.servers.first.url))) ??
          (target.servers.isEmpty ? null : _identityKey(target.servers.first.identityKey));
      return run(
        AccountContext(
          connection: connection,
          account: account,
          words: words,
          passkeys: _vault.platform.passkeys,
          suffixes: _vault.matcher.suffixes,
          pinnedOpaque2ServerKey: pinned,
          secretKey: held,
          secretKeyKeyVersion: keptAt,
          keepSecretKey: (key, {keyVersion}) =>
              keys.keep(connection.server, account.accountId, target.email, key, keyVersion: keyVersion ?? account.keyVersion),
          noteAddress: (email) => keys.note(connection.server, account.accountId, email),
          awaitAddress: (email, protocol) => keys.awaitAddress(connection.server, account.accountId, email, authProtocolVersion: protocol),
          pins: keys,
          dropAwaitedAddress: (email) => keys.dropAddressChangePins(connection.server, email),
          approvalMemory: _sync.approvalMemory(),
          clock: _vault.platform.clock,
        ),
      );
    });
  }

  /// The upgrade request of the live socket, `/kem/v1/live`: its `wss` address, and the access token and a fresh DPoP proof as the
  /// headers of the upgrade. Only the background asks (it is no op of the pages: the answer holds a token), and each answer is good for
  /// one attempt. Null when the vault doesn't sync with Klavidor Server.
  Future<Object?> liveUpgrade() async {
    _vault.requireSession();
    final target = _sync.klavidorTarget;
    if (target == null) return null;
    try {
      final upgrade = await _sync.klavidorHost().liveUpgrade(target);
      return {'url': upgrade.url.toString(), 'headers': upgrade.headers};
    } catch (error) {
      final failure = accountFailure(error);
      if (identical(failure, error)) rethrow;
      throw failure;
    }
  }

  Future<Object?> _dispatch(String op, Map<String, Object?> a) {
    switch (op) {
      // Making an account, and moving a vault: the sync's own steps
      case 'register':
        return _sync.registerKlavidor(a);
      case 'secretKeyNew':
        return _sync.newSecretKey(_text(a, 'server'), _text(a, 'email'));
      case 'moveStatus':
        return _sync.moveStatus();
      case 'moveStart':
        return _sync.moveStart(a);
      case 'moveCancel':
        return _sync.moveCancel();
      // Devices and their approvals
      case 'devices':
        return _withAccount(listDevices);
      case 'signOutDevice':
        return _withAccount((c) => signOutDevice(c, _text(a, 'deviceId')));
      case 'fingerprint':
        return _withAccount((c) async => <String, Object?>{'fingerprint': fingerprintOfAccount(c.account)});
      case 'approvals':
        return _withAccount(listApprovals);
      case 'approvalCompletions':
        final list = CoreDataAccess(_vault).approvalWords;
        final typed = _text(a, 'typed');
        return Future.value({'words': list == null ? const <String>[] : approvalWordCompletions(typed, list)});
      case 'approve':
        return _withAccount((c) => approveDevice(c, _text(a, 'id'), _words(a), proof: () => _freshProofOf(c, a)));
      case 'deviceRequests':
        return _withAccount((c) => setDeviceRequests(c, _flag(a, 'allow', fallback: false), proof: () => _freshProofOf(c, a)));
      case 'deny':
        return _withAccount((c) => denyDevice(c, _text(a, 'id')));
      // Emergency access
      case 'emergency':
        return _withAccount(emergencyOverview);
      case 'emergencyInvite':
        return _withAccount((c) => emergencyInvite(c, _text(a, 'email'), _text(a, 'kind'), _number(a, 'waitDays')));
      case 'emergencyRevoke':
        return _withAccount((c) => emergencyRevoke(c, _text(a, 'id')));
      case 'emergencyStep':
        return _withAccount(
          (c) => emergencyStep(c, _text(a, 'id'), _text(a, 'step'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'emergencyContact':
        final asked = _text(a, 'id');
        return _withAccount((c) => emergencyContact(c, asked, shown: (bundle) => _shownContacts[asked] = bundle));
      case 'emergencyConfirm':
        final id = _text(a, 'id');
        return _withAccount((c) => emergencyConfirm(c, id, _text(a, 'fingerprint'), shown: _shownContacts[id]));
      case 'emergencyKey':
        return _withAccount((c) => emergencyKey(c, _text(a, 'id')));
      // The Recovery Kit
      case 'recoveryKit':
        return _withAccount((c) async => {'kit': await kitRecord(c), 'firstNeedsProof': await _lists(c, 'approval-proof')});
      case 'proofRequest':
        return _withAccount(proofRequest);
      case 'kitMake':
        return _withAccount((c) async {
          final earlier = _kit;
          // The same kit again while the server may or may not have it: the pieces already kept stay the ones to keep
          final waits = earlier != null && _kitUnsettled == c.account.accountId && earlier.keyVersion == c.account.keyVersion;
          final again = waits && (await kitRecord(c))?['kitId'] != earlier.kitId ? earlier : null;
          if (again == null) _kitUnsettled = null;
          final kit = _kit = again ?? await makeKitFor(c);
          return {'kitId': kit.kitId, 'pieces': kit.pieces};
        });
      case 'kitCancel':
        if (_kitUnsettled == null) _kit = null;
        return Future.value(const <String, Object?>{});
      case 'kitKeep':
        return _withAccount((c) async {
          final kit = _kit;
          if (kit == null) throw const CoreFailure(CoreFailure.invalid, 'no kit was made');
          final proves = await _lists(c, 'approval-proof');
          final Object? kept;
          try {
            kept = await keepKit(
              c,
              kit,
              typed: _text(a, 'piece'),
              proof: _code(a),
              firstProof: proves ? () => freshProof(c, code: _code(a), password: _pw(a), webauthn: _webauthn(a)) : null,
            );
          } on CoreFailure catch (failure) {
            if (failure.code == 'kitUnconfirmed') _kitUnsettled = c.account.accountId;
            rethrow;
          }
          _kit = null;
          _kitUnsettled = null;
          return {'kit': kept};
        });
      case 'kitRemove':
        return _withAccount((c) => removeKit(c, _text(a, 'proof')));
      // Second steps
      case 'twoStep':
        return _withAccount(twoStepList);
      case 'totpBegin':
        return _withAccount(totpBegin);
      case 'totpConfirm':
        return _withAccount((c) => totpConfirm(c, _text(a, 'code'), proofCode: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      case 'emailBegin':
        return _withAccount((c) => emailBegin(c, _text(a, 'address')));
      case 'emailConfirm':
        return _withAccount(
          (c) => emailConfirm(c, _text(a, 'address'), _text(a, 'code'), proofCode: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'emailOff':
        return _withAccount((c) => emailOff(c, _code(a), password: _pw(a), webauthn: _webauthn(a)));
      case 'recoveryCode':
        return _withAccount((c) => recoveryCode(c, _optional(a, 'proof')));
      case 'totpOff':
        return _withAccount((c) => totpOff(c, code: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      // Security keys and passkeys
      case 'securityKeys':
        return _withAccount(securityKeyList);
      case 'securityKeyAdd':
        return _withAccount(
          (c) =>
              securityKeyAdd(c, _vault.platform.passkeyCreator, _text(a, 'name'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'securityKeyRemove':
        return _withAccount((c) => securityKeyRemove(c, _number(a, 'slot'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      case 'passkeys':
        return _withAccount(passkeyList);
      case 'passkeyAdd':
        return _withAccount(
          (c) => passkeyAdd(c, _vault.platform.passkeyCreator, _text(a, 'name'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'passkeyRemove':
        return _withAccount((c) => passkeyRemove(c, _text(a, 'id'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      // The master password, the sign-in address and erasing the account
      case 'profile':
        return _profileView();
      // The Secret Key of the account, and its Emergency Sheet
      case 'secretKeySheet':
        return _secretKeyShow(a);
      case 'secretKeyStart':
        return _secretKeyStart(a);
      case 'secretKeyAdd':
        return _secretKeyAdd(a);
      case 'secretKeyUse':
        return _withAccount(useAccountSecretKey);
      case 'signedOnly':
        return _signedOnly(_optional(a, 'space'));
      case 'requireSignedOnly':
        return _requireSignedOnly(_optional(a, 'space'));
      case 'changePassword':
        return _changePassword(a);
      // Replacing the vault key
      case 'vaultKeyPlan':
        return _rotation.plan();
      case 'vaultKeyStart':
        return _rotation.start(
          password: _optional(a, 'password'),
          newSecretKey: _flag(a, 'newSecretKey', fallback: false),
          copied: _flag(a, 'copied', fallback: false),
          makeKit: _flag(a, 'makeKit', fallback: true),
          keep: _strings(a, 'keep'),
          dropConflicts: _flag(a, 'dropConflicts', fallback: false),
          goOnWithout: _strings(a, 'goOnWithout'),
          page: _optional(a, 'page'),
        );
      case 'vaultKeyResume':
        return _rotation.resume(password: _optional(a, 'password'), page: _optional(a, 'page'));
      case 'vaultKeySpaces':
        return _rotation.finishSpaces(password: _optional(a, 'password'), page: _optional(a, 'page'));
      case 'vaultKeyAbandon':
        return _rotation.abandon(page: _optional(a, 'page'));
      case 'vaultKeyDeleteItem':
        return _rotation
            .deleteUnreadable(_text(a, 'id'), _number(a, 'revision'), hash: _optional(a, 'hash'), space: _optional(a, 'space'))
            .then((_) => const <String, Object?>{});
      case 'vaultKeyState':
        return _rotation.read(page: _optional(a, 'page'), seen: _flag(a, 'seen', fallback: false));
      case 'vaultKeySaved':
        return Future.sync(
          () => _rotation.saved(
            piece: _optional(a, 'piece'),
            lastGroup: _optional(a, 'lastGroup'),
            cancel: _flag(a, 'cancel', fallback: false),
            page: _optional(a, 'page'),
          ),
        );
      case 'vaultKeyProof':
        return Future.sync(
          () => _rotation.proof(
            code: _code(a),
            webauthn: _webauthn(a),
            cancel: _flag(a, 'cancel', fallback: false),
            page: _optional(a, 'page'),
          ),
        );
      case 'emailChange':
        return _withAccount((c) => requestEmailChange(c, newEmail: _text(a, 'newEmail'), password: _text(a, 'password'), code: _code(a)));
      case 'emailChangeCancel':
        return _withAccount(cancelEmailChange);
      case 'emailChangeConfirm':
        return _withAccount((c) => confirmEmailChange(c, _text(a, 'token')));
      case 'deleteAccount':
        return _deleteAccount(a);
      // Data breach by email
      case 'breachConfig':
        return _breachConfig();
      case 'breachCheck':
        return _withAccount((c) => breachCheck(c, _text(a, 'email')));
      case 'breachProofStart':
        return _withAccount(breachProofStart);
      case 'breachProofFinish':
        return _withAccount((c) => breachProofFinish(c, _text(a, 'code')));
    }
    throw CoreFailure(CoreFailure.invalid, 'no such op: $op');
  }

  /// The keys of each emergency contact as the page was last shown their digits.
  final _shownContacts = <String, Uint8List>{};

  KlavidorTarget get _target =>
      _sync.klavidorTarget ?? (throw const CoreFailure('notKlavidor', 'the vault does not sync with Klavidor Server'));

  /// Whether the server takes only signed changes, of the vault or of [space]; a yes is remembered on this device.
  Future<Object?> _signedOnly(String? space) async => {'required': await _sync.klavidorHost().signedWritesRequired(_target, space: space)};

  /// Turns that on, once what is unsigned is signed: `left` names what couldn't be, and the setting then stays off.
  Future<Object?> _requireSignedOnly(String? space) async {
    try {
      if (space == null) {
        await _sync.klavidorHost().requireSignedWrites(_target);
      } else {
        await _sync.spaces.requireSignedWrites(space);
      }
    } on KmUnsignedLeft catch (left) {
      return {
        'left': [
          for (final item in left.items)
            {'id': item.id, 'name': item.name, 'collection': ?(space == null ? null : _sync.spaces.collectionName(space, item.collection))},
        ],
      };
    }
    return const <String, Object?>{};
  }

  /// Whether the server lists [feature]; false when it can't be asked, as the call that follows then says why.
  Future<bool> _lists(AccountContext c, String feature) async {
    try {
      return (await c.api.config(c.server)).features.contains(feature);
    } on Object {
      return false;
    }
  }

  /// The fresh proof's code, master password, or WebAuthn flag, as a request that takes one carries them.
  String? _code(Map<String, Object?> a) => _optional(a, 'proof');
  String? _pw(Map<String, Object?> a) => _optional(a, 'password');
  bool _webauthn(Map<String, Object?> a) => _flag(a, 'webauthn', fallback: false);

  Future<Object?> _changePassword(Map<String, Object?> a) {
    final current = _text(a, 'current');
    final next = _text(a, 'next');
    final others = _flag(a, 'signOutOthers', fallback: true);
    return _withAccount((c) async {
      // Scored against what the account is known by, as when the account was made
      final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
      final known = [textOf(profile['email']), textOf(profile['name']), c.server.host].whereType<String>().toList();
      if (!strongEnough(_vault, next, userInputs: known)) throw const CoreFailure('weakPassword', 'the new password is too weak');
      return changePassword(c, current: current, next: next, signOutOthers: others, code: _code(a));
    });
  }

  Future<KmFreshProof?> _freshProofOf(AccountContext c, Map<String, Object?> a) =>
      freshProofOf(c, code: _code(a), password: _pw(a), webauthn: _webauthn(a));

  List<String> _words(Map<String, Object?> args) {
    final value = args['words'];
    if (value is! List<Object?> || value.any((word) => word is! String)) {
      throw const CoreFailure(CoreFailure.invalid, 'words is not a list of words');
    }
    return value.cast<String>();
  }

  /// The profile; a Secret Key held is noted under the address the account has now, which a confirmed change of address moved.
  Future<Object?> _profileView() => _withAccount((c) async {
    final view = await profileView(c) as Map<String, Object?>;
    final email = view['email']! as String;
    // The address only: the key held may just have given way to the one that replaced it
    if (c.secretKey != null) await _sync.secretKeys().note(c.server, c.account.accountId, email);
    final offer = await vaultKeyOffer(_sync.sealedValues(), c.account.accountId, c.account.keyVersion);
    view['replaceVaultKey'] = offer;
    // A server that can't replace it safely yet is updated first
    if (offer != null && !await serverReplacesSafely(c.api, c.server)) view['replaceAfterUpdate'] = true;
    return view;
  });

  /// The Emergency Sheet again, for the person who knows the vault password.
  Future<Object?> _secretKeyShow(Map<String, Object?> a) async {
    await _vault.verifyPassword(_text(a, 'password'));
    return _withAccount((c) async {
      final key = await agreedSecretKey(c) ?? (throw const CoreFailure('secretKeyNotHeld'));
      return secretKeySheet(c.server, (await _emailOf(c)), key);
    });
  }

  /// The sheet of the key to add: a new one, held until its last group is typed back. An account that has a copy of a key
  /// already is said so, and its sheet is shown only with this browser's password.
  Future<Object?> _secretKeyStart(Map<String, Object?> a) async {
    final unlock = _optional(a, 'unlock');
    if (unlock != null) await _vault.verifyPassword(unlock);
    return _withAccount((c) async {
      final email = await _emailOf(c);
      final existing = await agreedSecretKey(c);
      if (existing == null) return _sync.newSecretKey(c.server.toString(), email);
      if (unlock == null) return <String, Object?>{'existing': true};
      return <String, Object?>{...secretKeySheet(c.server, email, existing), 'existing': true};
    });
  }

  /// Gives the account its Secret Key, once the person has typed the sheet's last group.
  Future<Object?> _secretKeyAdd(Map<String, Object?> a) async {
    final lastGroup = _text(a, 'lastGroup');
    final added = await _withAccount((c) async {
      final email = await _emailOf(c);
      final existing = await agreedSecretKey(c);
      final KmSecretKeyV2 key;
      if (existing == null) {
        final typed = _sync.typedNewKey(c.server, email, lastGroup);
        key = typed.key ?? (throw CoreFailure(typed.problem!));
      } else {
        key = existing;
        if (!key.matchesLastGroup(lastGroup)) throw const CoreFailure('secretKeyNotTyped');
      }
      final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
      // Kept aside by an earlier try: the server may still take what that one sent
      var sentBefore = false;
      if (existing == null) {
        for (final earlier in await _sync.secretKeys().pendingKeys(c.server, email)) {
          sentBefore = sentBefore || earlier == key;
          earlier.wipeKey();
        }
      }
      // A new key is kept aside from before the write: with no answer the account may have it, and the next sign-in tries it
      if (existing == null) await _sync.secretKeys().keepPending(c.server, email, key);
      try {
        if (profile['hasPassword'] != false) {
          await addSecretKey(c, password: _text(a, 'password'), secretKey: key, code: _code(a));
        } else if (existing == null) {
          await saveSecretKeyCopy(c, key, proof: await kmProofWire(await _freshProofOf(c, a)));
        }
      } on Object catch (error) {
        final failure = accountFailure(error);
        // A key the account had already may be this one, whatever went wrong
        final unused = existing == null && !sentBefore && profile['secretKeyVersion'] != 2;
        if (unused && !(failure is CoreFailure && const {'secretKeyUnconfirmed', 'accountBusy'}.contains(failure.code))) {
          await _sync.secretKeys().dropPending(c.server, email, only: key);
        }
        rethrow;
      }
      await _sync.secretKeys().keep(c.server, c.account.accountId, email, key, keyVersion: c.account.keyVersion);
      // The account has this key now: a restored server's sign-in no longer tries without one
      await _sync.klavidorPins().clearRestored(c.server, email);
      // Proved now: a key kept aside for this address is done with
      await _sync.secretKeys().dropPending(c.server, email);
      // Copies of the vault key made before don't need this key: replacing the vault key is offered
      await noteSecretKeyAdded(_sync.sealedValues(), c.account.accountId, c.account.keyVersion);
      if (existing == null) key.wipeKey();
      return const <String, Object?>{};
    });
    _sync.forgetNewKey();
    return added;
  }

  Future<String> _emailOf(AccountContext c) async => textOf(objectOf(await c.call('GET', '/account/profile'), 'a profile')['email']) ?? '';

  /// The breach lookup's settings, with the addresses of the vault's logins to offer.
  Future<Object?> _breachConfig() {
    final usernames = [for (final login in _vault.lists.logins) login.username];
    return _withAccount((c) => breachConfig(c, _sync.klavidorTarget?.email ?? '', usernames));
  }

  /// Erases the account on the server, then signs this browser out of Klavidor Server (its session ended with the account).
  Future<Object?> _deleteAccount(Map<String, Object?> a) async {
    final typed = _text(a, 'typed');
    final password = _text(a, 'password');
    final gone = await _withAccount((c) async {
      await deleteAccount(c, typed: typed, password: password, code: _code(a));
      return (server: c.server, accountId: c.account.accountId);
    });
    await _sync.secretKeys().forget(gone.server, gone.accountId);
    // The account is gone, so what its spaces were never sent can't be: it goes into the person's own vault
    await _sync.signOut('keep');
    await _rotation.forget();
    return const <String, Object?>{};
  }
}

/// The bytes of a server list entry's identity key, or null when it names none that reads.
Uint8List? _identityKey(String? text) {
  if (text == null) return null;
  try {
    return b64urlDecode(text);
  } on MalformedException {
    return null;
  }
}

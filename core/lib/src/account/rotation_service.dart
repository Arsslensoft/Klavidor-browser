// Replacing the account's vault key from the account page: Klavidor-core's engine (km_rotation.dart) does the work, and this
// carries its questions to the page. A rotation runs while the page is asked things, so it is not one call: `vaultKeyStart` (or
// resume, or the spaces left) begins it, `vaultKeyState` says where it is and what it waits for, and `vaultKeySaved` and
// `vaultKeyProof` answer. A question nobody is there to answer is answered no. Nothing of it outlives the open vault; an
// interrupted one is kept by the engine and resumed.
import 'dart:async';
import 'dart:typed_data';

import 'package:klavidor_core/crypto/account/encoding.dart' show b64urlEncode;
import 'package:klavidor_core/crypto/account/secret_key.dart' show KmSecretKeyV2;
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account_changes.dart';
import 'package:klavidor_core/features/sync/klavidor/km_auth_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_fresh_proof.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show kmAccountKeys, kmSignOutKeys;
import 'package:klavidor_core/features/sync/klavidor/km_marks.dart';
import 'package:klavidor_core/features/sync/klavidor/km_passkey.dart' show kmPasskeyRpIdAllowed;
import 'package:klavidor_core/features/sync/klavidor/km_rotation.dart';
import 'package:klavidor_core/features/sync/klavidor/km_unreadable.dart';

import '../failure.dart';
import '../sync_service.dart';
import '../vault_service.dart';
import 'account_context.dart';
import 'credentials.dart' show webauthnProof;
import 'kit_service.dart' show normalizePiece;
import 'rotation_run.dart';
import 'sheet.dart';
import 'vault_key_offer.dart';

/// Runs [action] with the open account over the connection to the server in use.
typedef WithAccount = Future<void> Function(Future<void> Function(AccountContext c) action);

/// Says, until the page took note, that what was put on screen for a dropped replacement is good for nothing.
const _voidKey = 'backmycodes_kemlock_rotation_void';

class RotationService {
  RotationService(this._sync, this._vault, this._withAccount);

  final SyncService _sync;
  final VaultService _vault;
  final WithAccount _withAccount;

  RotationRun? _run;

  /// The keys of the contacts as the plans showed them, by "grant fingerprint": what was compared is what is kept.
  final Map<String, String> _shown = {};

  /// Before the vault locks: a sheet that was not said to be kept is taken back while the vault can still be written.
  Future<void> settle() async {
    final run = _run;
    if (run?.saved == null) return;
    run!.release();
    await run.ended.future.timeout(const Duration(seconds: 5), onTimeout: () {});
  }

  /// Forgets what is held, when the vault locks.
  void unload() {
    _run?.release();
    _run = null;
    _shown.clear();
    _sync.keysRotating = false;
  }

  /// Forgets what a replacement left that a sign-out keeps: the account it was of is gone.
  Future<void> forget() async {
    final values = _values;
    for (final key in kmAccountKeys) {
      if (!kmSignOutKeys.contains(key)) values.remove(key);
    }
    values
      ..remove(oldPasskeyCopyKey)
      ..remove(secretKeyAddedKey)
      ..remove(_voidKey);
    await values.flush();
  }

  SealedValues get _values => SealedValues(_vault.vault, _vault.requireSession());

  void _requireHome() {
    // Only the account's home server takes new keys
    if (_sync.homeAway() != null) throw const CoreFailure('homeAway');
  }

  KmAccountChanges _changes(AccountContext c) => KmAccountChanges(
    connection: c.connection,
    opaque: _sync.opaque(),
    pinnedOpaque2ServerKey: c.pinnedOpaque2ServerKey,
    pins: _sync.secretKeys(),
    clock: c.clock,
  );

  KmRotation _rotation(AccountContext c, KmAccountChanges changes) => KmRotation(
    connection: c.connection,
    values: _values,
    changes: changes,
    spaceSync: (space, account) => _sync.spaces.spaceSyncFor(space, c.connection, account),
    // Kept as the account's other calls keep it (account_context.dart)
    saveSecretKey: (key, keyVersion) async => c.keepSecretKey?.call(key, keyVersion: keyVersion),
    onKeys: (KmAccount account) => kmRaiseKeyMark(_sync.keyMarks(), account.accountId, account.publicBundle),
    clock: c.clock,
  );

  /// The Secret Key this browser holds for the account, or none.
  Future<KmHeldSecretKey> _held(AccountContext c) async => KmHeldSecretKey(
    v2: c.secretKey,
    v1: c.secretKey == null ? await _sync.secretKeys().loadSecretKey(c.server, c.account.accountId) : null,
  );

  /// The word the page has for [issue]. Some have one of their own here: other calls have their words for those names.
  static String _word(KmRotationIssue issue) => switch (issue) {
    KmRotationIssue.tooManyTries => 'serverSaidWait',
    KmRotationIssue.cancelled => 'rotationCancelled',
    KmRotationIssue.proofRefused => 'rotationProofRefused',
    _ => issue.name,
  };

  /// The engine's refusals as the code the page has words for.
  Future<T> _refusals<T>(Future<T> Function() work) async {
    try {
      return await work();
    } on KmRotationError catch (error) {
      throw CoreFailure(_word(error.issue));
    }
  }

  /// What a rotation will touch and what blocks it, or that an unfinished one waits.
  Future<Object?> plan() => _refusals(_plan);

  Future<Object?> _plan() async {
    _requireHome();
    final pending = await KmRotation.pending(_values);
    Object? out;
    await _withAccount((c) async {
      final held = await _held(c);
      final changes = _changes(c);
      final profile = await changes.profile();
      final common = <String, Object?>{
        'hasPassword': profile.hasPassword,
        'needsProof': profile.twoStep || !profile.hasPassword,
        'webauthnProof': c.passkeys != null,
        'holdsSecretKey': held.version != 0,
        'server': c.server.toString(),
        'email': profile.email,
      };
      if (pending != null) {
        out = {...common, 'pending': true, 'unreadable': pending.unreadable, 'otherAccount': pending.otherAccount};
        return;
      }
      final plan = await _rotation(c, changes).plan();
      final config = await c.api.config(c.server);
      final oldPasskeyCopy = await _openedByOldCopy(c);
      for (final contact in plan.contacts) {
        if (contact.bundle case final bundle?) _shown['${contact.grantId} ${contact.fingerprint}'] = bundle;
      }
      out = {
        ...common,
        'pending': false,
        'keyVersion': plan.keyVersion,
        'secretKeyVersion': plan.secretKeyVersion,
        'canNewSecretKey': plan.canNewSecretKey,
        'keepsPasskeys': plan.canWrapPasskeys && c.passkeys != null,
        'hasKit': plan.hasKit,
        'items': plan.items,
        'sends': plan.sends,
        'spaces': plan.spaces,
        'passkeys': plan.passkeys.length,
        'contacts': [
          for (final contact in plan.contacts) {'grantId': contact.grantId, 'email': contact.email, 'fingerprint': contact.fingerprint},
        ],
        'previousKeys': plan.previousKeys,
        'spaceKeysToReplace': plan.spaceKeysToReplace,
        'blockers': [
          for (final blocker in plan.blockers)
            {
              'issue': _word(blocker.issue),
              'space': blocker.space,
              'spaceName': ?(blocker.space == null ? null : _sync.spaces.spaceName(blocker.space!)),
            },
        ],
        'conflicts': plan.conflicts,
        'replicas': plan.replicas,
        'held': _named(plan.held),
        'broken': [
          for (final item in plan.unreadable)
            {'id': item.id, 'kind': item.kind, 'name': item.name, 'revision': item.revision, 'hash': ?plan.unreadableHashes[item.id]},
        ],
        'spacesLosingKeys': _spaceNames(plan.spacesLosingKeys),
        'older': _named(plan.older),
        'reconfirmSpaces': _spaceNames(plan.reconfirmSpaces),
        'oldPasskeyCopy': oldPasskeyCopy,
        'replacesSafely': config.replacesVaultKeySafely,
        'takesPasskeyCopies': config.features.contains('prf-wrap-2'),
      };
    });
    return out;
  }

  /// Whether an old copy of the account's key, made for a passkey, opened the vault at the key version in use.
  Future<bool> _openedByOldCopy(AccountContext c) async =>
      await vaultKeyOffer(_values, c.account.accountId, c.account.keyVersion) == 'oldCopy';

  List<String> _spaceNames(List<String> spaces) => [for (final space in spaces) _sync.spaces.spaceName(space)];

  /// The items of the spaces that wait because some don't open, as this device's last read of each has them.
  Future<Map<String, List<Map<String, Object?>>>> _unopened(KmRotationResult result) async => {
    for (final issue in result.spaceIssues)
      if (issue.reason == KmRotationSpaceReason.unreadableItems) issue.space: await _sync.spaces.cachedItems(issue.space, issue.items),
  };

  static List<Map<String, Object?>> _named(List<KmRotationItem> items) => [
    for (final item in items) {'id': item.id, 'kind': item.kind, 'name': item.name},
  ];

  /// Replaces the vault key. [keep] is the emergency contacts whose fingerprint the person compared, each with it: every other
  /// contact is removed, and each is kept with the keys a plan showed under that fingerprint. [copied] says someone may have a
  /// copy of the vault or the server: with that, or with an old passkey copy, a new Secret Key is not left out and the keys of
  /// the shared spaces are replaced too.
  Future<Object?> start({
    String? password,
    required bool newSecretKey,
    required bool copied,
    required bool makeKit,
    required List<String> keep,
    required bool dropConflicts,
    required List<String> goOnWithout,
    String? page,
  }) {
    final emergencyKeep = <String, String>{};
    for (final one in keep) {
      final bundle = _shown[one];
      if (bundle == null) throw const CoreFailure('contactChanged');
      emergencyKeep[one.split(' ').first] = bundle;
    }
    return _begin(
      page: page,
      work: (c, rotation, prompts, held, report) async {
        final result = await rotation.rotate(
          KmRotationRequest(
            password: password,
            secretKey: held,
            newSecretKey: newSecretKey,
            mayBeCopied: copied || await _openedByOldCopy(c),
            makeKit: makeKit,
            emergencyKeep: emergencyKeep,
            dropConflicts: dropConflicts,
            goOnWithout: goOnWithout.toSet(),
          ),
          prompts,
          onProgress: report,
        );
        return result;
      },
    );
  }

  Future<Object?> resume({String? password, String? page}) => _begin(
    page: page,
    work: (c, rotation, prompts, held, report) => rotation.resume(prompts, password: password, secretKey: held, onProgress: report),
  );

  Future<Object?> finishSpaces({String? password, String? page}) => _begin(
    page: page,
    spacesOnly: true,
    work: (c, rotation, prompts, held, report) => rotation.finishSpaces(prompts, password: password, secretKey: held, onProgress: report),
  );

  /// Drops the new keys of an unfinished rotation, unless they are in: then it is finished, and `vaultKeyState` says how.
  /// The answer says which: `finished`; `superseded`, other keys took their place and `vaultKeyState` says what to keep; `unused`, the server holds older keys than the new ones, which so were never put in
  /// use; `unknown`, forgotten with no telling (another account's, unreadable, or the server said no lower version); or
  /// `nothing`, there was none.
  Future<Object?> abandon({String? page}) async {
    if (_run?.running ?? false) throw const CoreFailure('rotationRunning');
    _requireHome();
    final before = _run;
    // Marked at once: no other page begins or finishes one meanwhile
    final run = _run = RotationRun(page: page);
    _sync.keysRotating = true;
    var outcome = 'unknown';
    try {
      await _sync.idle();
      final pending = await KmRotation.pending(_values);
      if (pending == null) {
        outcome = 'nothing';
      } else if (pending.otherAccount || pending.unreadable) {
        // The journal alone: what else is kept is the signed-in account's
        await KmRotation.forget(_values);
      } else {
        await _refusals(
          () => _withAccount((c) async {
            final changes = _changes(c);
            run
              ..server = c.server
              ..email = (await changes.profile()).email;
            if (await _rotation(c, changes).abandon() case final result?) {
              run
                ..finish(result)
                ..spaceItems = await _unopened(result);
              outcome = result.stage == KmRotationStage.superseded ? 'superseded' : 'finished';
            } else if (await _neverUsed(c, pending.toVersion)) {
              outcome = 'unused';
            }
          }),
        );
      }
    } finally {
      run
        ..release()
        ..running = false
        ..ended.complete();
      if (identical(_run, run)) {
        _run = run.result == null ? (outcome == 'nothing' ? before : null) : run;
        _sync.keysRotating = false;
      }
    }
    if (run.result != null) unawaited(_sync.syncNow().then<void>((_) {}, onError: (Object _) {}));
    return <String, Object?>{'outcome': outcome};
  }

  /// Whether keys of [version] were never put in use: this device holds older ones, and so does the server.
  Future<bool> _neverUsed(AccountContext c, int version) async {
    if (c.account.keyVersion >= version) return false;
    try {
      final keys = await c.connection.call((token) => KmAuthApi(c.api).accountKeys(c.server, token));
      return keys.keyVersion < version;
    } on Object {
      return false;
    }
  }

  /// Deletes, on every device, an item that stops the replacement because it doesn't open, at exactly [revision] and, where
  /// the plan said it, the content [hash]. One of a shared space is named with its [space].
  Future<void> deleteUnreadable(String id, int revision, {String? hash, String? space}) async {
    if (_run?.running ?? false) throw const CoreFailure('rotationRunning');
    _requireHome();
    try {
      if (space == null) {
        await _sync.deleteUnreadable(id, revision, hash: hash);
      } else {
        await _sync.spaces.deleteUnreadable(space, id, revision: revision, hash: hash);
        _run?.spaceItems[space]?.removeWhere((item) => item['id'] == id);
      }
    } on KmUnreadableError catch (error) {
      final problem = error.problem.name;
      throw CoreFailure('unreadable${problem[0].toUpperCase()}${problem.substring(1)}');
    } catch (error) {
      throw accountFailure(error);
    }
  }

  Future<Object?> _begin({
    String? page,
    bool spacesOnly = false,
    required Future<KmRotationResult> Function(
      AccountContext c,
      KmRotation rotation,
      KmRotationPrompts prompts,
      KmHeldSecretKey held,
      KmRotationReport report,
    )
    work,
  }) async {
    if (_run?.running ?? false) throw const CoreFailure('rotationRunning');
    _requireHome();
    final run = _run = RotationRun(page: page)..spacesOnly = spacesOnly;
    // A sync meanwhile would only make the engine start its rounds over
    _sync.keysRotating = true;
    _values.remove(_voidKey);
    unawaited(_drive(run, work));
    return state(page: page);
  }

  Future<void> _drive(
    RotationRun run,
    Future<KmRotationResult> Function(
      AccountContext c,
      KmRotation rotation,
      KmRotationPrompts prompts,
      KmHeldSecretKey held,
      KmRotationReport report,
    )
    work,
  ) async {
    try {
      // A sync that was under way ends first: it would write under the key that is being replaced
      await _sync.idle();
      if (!identical(_run, run)) return;
      await _withAccount((c) async {
        final key = await _held(c);
        final changes = _changes(c);
        final profile = await changes.profile();
        run
          ..server = c.server
          ..email = profile.email;
        final needsProof = profile.twoStep || !profile.hasPassword;
        run.keyProof = () => KmFreshProof.later(() async => KmFreshProof.webauthn(await webauthnProof(c, passkeys: c.passkeys)));
        final prompts = KmRotationPrompts(
          proof: (use) async {
            if (!needsProof || !identical(_run, run)) return null;
            final waiting = run.proof = Completer<KmFreshProof?>();
            run
              ..ask = 'proof'
              ..proofUse = use.name
              ..watch.seen();
            return waiting.future;
          },
          proofRefused: (use) => run.proofRefused = true,
          confirmSaved: (save) => run.askToKeep(
            save,
            values: _values,
            voidKey: _voidKey,
            note: {'accountId': _sync.syncSettings.klavidor?.accountId},
            current: () => identical(_run, run),
          ),
          passkeyPrf: c.passkeys == null ? null : (passkey, prfInput) => rotationPasskeyPrf(c, passkey, prfInput),
        );
        final result = await work(c, _rotation(c, changes), prompts, key, (progress) {
          run
            ..phase = progress.phase.name
            ..done = progress.done
            ..total = progress.total;
        });
        run.finish(result);
        run.spaceItems = await _unopened(result);
      });
    } on KmRotationError catch (error) {
      run
        ..error = _word(error.issue)
        ..items = error.named
        ..space = error.issue.name.startsWith('space') ? error.detail : null;
    } catch (error) {
      final failure = accountFailure(error);
      run.error = failure is CoreFailure ? failure.code : 'failed';
    } finally {
      run
        ..release()
        ..running = false;
      run.ended.complete();
      if (identical(_run, run)) {
        _sync.keysRotating = false;
        // The engine dropped the sync's cursor: everything is read again under the new keys
        if (run.result != null) unawaited(_sync.syncNow().then<void>((_) {}, onError: (Object _) {}));
      }
    }
  }

  Map<String, Object?>? _sheet(RotationRun run, KmSecretKeyV2? key) => key == null ? null : secretKeySheet(run.server!, run.email, key);

  /// What `vaultKeyState` answers: [state], or, with no run held, that what was once shown is good for nothing. [seen] says
  /// the person took note of that.
  Future<Object?> read({String? page, bool seen = false}) async {
    if (seen) {
      final values = _values..remove(_voidKey);
      await values.flush();
      if (_run?.running != true) _run = null;
    }
    if (_run == null && await KmRotation.pending(_values) == null) {
      final stored = await _values.load(_voidKey);
      if (stored is Map<String, Object?> && stored['accountId'] == _sync.syncSettings.klavidor?.accountId) {
        return const <String, Object?>{'running': false, 'destroy': true};
      }
    }
    return state(page: page);
  }

  /// Where the rotation is, and what it waits for. The new kit and Secret Key of a finished one are in one answer only, to
  /// the page that runs it.
  Object? state({String? page}) {
    final run = _run;
    if (run == null) return const <String, Object?>{'running': false};
    if (run.ask != null) run.watch.seen(run.ask == 'save' ? rotationSavePatience : null);
    final save = run.toSave;
    final result = run.running ? null : run.result;
    final secrets = result == null ? null : run.take(page);
    return <String, Object?>{
      'running': run.running,
      'phase': run.phase,
      'done': run.done,
      'total': run.total,
      'ask': run.ask,
      if (run.ask == 'proof') 'proofUse': run.proofUse,
      if (run.ask == 'proof' && run.proofRefused) 'proofRefused': true,
      if (run.ask == 'save' && save != null) 'save': {'kitPieces': save.kitPieces, 'sheet': _sheet(run, save.secretKey)},
      if (run.error != null) 'error': run.error,
      if (run.space != null) 'space': run.space,
      if (run.space != null) 'spaceName': _sync.spaces.spaceName(run.space!),
      if (run.items.isNotEmpty) 'items': _named(run.items),
      if (run.droppedShown) 'destroy': true,
      if (result != null)
        'result': {
          'stage': result.stage.name,
          'issue': result.issue == null ? null : _word(result.issue!),
          'issueItems': _named(result.issueItems),
          'keyVersion': result.keyVersion,
          'fingerprint': result.fingerprint,
          if (!run.spacesOnly) 'newKit': run.newKit,
          if (!run.spacesOnly) 'newSecretKey': run.newSecretKey,
          'kitPieces': secrets!.kitPieces,
          'sheet': _sheet(run, secrets.secretKey),
          'droppedPasskeys': result.droppedPasskeys.length,
          'droppedContacts': result.droppedContacts,
          'droppedRecovery': result.droppedRecovery,
          'replicasPending': [
            for (final replica in result.replicasPending)
              if (!result.replicasKeepingOldCopies.contains(replica)) replica,
          ],
          'replicasKeepingOldCopies': result.replicasKeepingOldCopies,
          'pendingSpaces': result.pendingSpaces.length,
          'pendingSpaceNames': [for (final space in result.pendingSpaces) _sync.spaces.spaceName(space)],
          'leftBehind': _named(result.leftBehind),
          'reconfirmSpaces': _spaceNames(result.reconfirmSpaces),
          'spacesToAsk': _spaceNames(result.spacesToAsk),
          'spacesLosingKeys': _spaceNames(result.spacesLosingKeys),
          'spaceIssues': [
            for (final issue in result.spaceIssues)
              {
                'space': issue.space,
                'name': _sync.spaces.spaceName(issue.space),
                'reason': issue.reason.name,
                'items': run.spaceItems[issue.space] ?? const <Map<String, Object?>>[],
              },
          ],
          'finishOnThisDevice': result.finishOnThisDevice,
          'mayHaveBeenInstalled': result.mayHaveBeenInstalled,
        },
    };
  }

  /// The person says they kept what was shown: a piece of the new kit and the new Secret Key's last group, typed back. Throws
  /// `pieceMismatch` or `secretKeyMismatch` and goes on waiting; [cancel] changes nothing on the server.
  Object? saved({String? piece, String? lastGroup, required bool cancel, String? page}) {
    final run = _run;
    final waiting = run?.saved;
    final save = run?.toSave;
    if (run == null || waiting == null || save == null) throw const CoreFailure(CoreFailure.invalid, 'nothing waits to be kept');
    if (!cancel) {
      if (save.kitPieces case final pieces?) {
        final typed = normalizePiece(piece ?? '');
        if (typed.isEmpty || !pieces.any((one) => normalizePiece(one) == typed)) throw const CoreFailure('pieceMismatch');
      }
      if (save.secretKey case final key? when !key.matchesLastGroup(lastGroup ?? '')) {
        throw const CoreFailure('secretKeyMismatch');
      }
    }
    run
      ..page = page
      ..saved = null
      ..toSave = null
      ..ask = null
      ..typedBack = !cancel
      ..watch.stop();
    waiting.complete(!cancel);
    return state(page: page);
  }

  /// The fresh proof the rotation waits for: a code, a passkey or security key ([webauthn]), or none ([cancel]).
  Object? proof({String? code, required bool webauthn, required bool cancel, String? page}) {
    final run = _run;
    final waiting = run?.proof;
    if (run == null || waiting == null) throw const CoreFailure(CoreFailure.invalid, 'no proof is waited for');
    final typed = code?.trim() ?? '';
    if (!cancel && !webauthn && typed.isEmpty) throw const CoreFailure('proofNeeded');
    run
      ..page = page
      ..proof = null
      ..ask = null
      ..proofRefused = false
      ..watch.stop();
    waiting.complete(
      cancel
          ? null
          : webauthn
          ? run.keyProof()
          : KmFreshProof.code(typed),
    );
    return state();
  }
}

/// The PRF output of [passkey], asked in the server's passkey page as a sign-in asks it; null when the person skips it or the
/// page can't, and the passkey then no longer opens the vault.
Future<Uint8List?> rotationPasskeyPrf(AccountContext c, KmRotationPasskey passkey, Uint8List prfInput) async {
  try {
    // The server says which name its passkeys are under; the challenge of this assertion goes to nobody
    final options = await KmAuthApi(c.api).passkeyOptions(c.server);
    // As at a sign-in: a passkey is used under the server's own name only, and only the one that was asked for
    if (!kmPasskeyRpIdAllowed(options.rpId, c.server, suffixes: c.suffixes)) return null;
    final assertion = await c.passkeys!.assertion(
      KmPasskeyOptions(sealedChallenge: '', challenge: options.challenge, rpId: options.rpId, credentialIds: [passkey.credentialId]),
      prfInput,
      c.server,
    );
    if (b64urlEncode(assertion.credentialId) != b64urlEncode(passkey.credentialId)) {
      assertion.prfOutput?.fillRange(0, assertion.prfOutput!.length, 0);
      return null;
    }
    return assertion.prfOutput;
  } on Object {
    return null;
  }
}

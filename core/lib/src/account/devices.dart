// The account's devices and the approvals of new ones (add-kemlock-server-sync, design 11): the list with each device's last use,
// signing one out, and the requests another device made to sign in, which this open browser approves by sealing the root key to the
// request's one-time key, or denies. The new device shows five words worked out from its key; this one never shows them, and
// takes all five typed, which it compares with the words it works out itself. A server that lists `approval-proof` also wants a
// fresh proof with the approval.
import 'package:klavidor_core/features/sync/klavidor/km_approvals.dart';
import 'package:klavidor_core/features/sync/klavidor/km_auth_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_fresh_proof.dart';

import '../failure.dart';
import 'account_context.dart';

/// The account's devices, most recently seen first as the server lists them.
Future<Object?> listDevices(AccountContext c) async {
  final devices = await c.connection.call((token) => KmAuthApi(c.api, clock: c.clock).devices(c.server, token));
  return {
    'devices': [
      for (final device in devices)
        {
          'id': device.id,
          'name': device.name,
          'kind': device.kind,
          'current': device.current || device.id == c.connection.session.deviceId,
          'trusted': device.trusted,
          'createdAt': millis(device.createdAt),
          'lastSeen': millis(device.lastSeen),
          'approvedBy': device.approvedBy,
        },
    ],
  };
}

/// Ends another device's session and deletes its key copy. This browser's own session ends with "Sign out of Klavidor Server".
Future<Object?> signOutDevice(AccountContext c, String deviceId) async {
  if (deviceId == c.connection.session.deviceId) {
    throw const CoreFailure(CoreFailure.invalid, 'this browser signs out from the sync card');
  }
  await c.connection.call((token) => KmAuthApi(c.api, clock: c.clock).signOutDevice(c.server, token, deviceId));
  return const <String, Object?>{};
}

KmApprovals _approvals(AccountContext c) {
  final words = c.words;
  if (words == null) throw const CoreFailure(CoreFailure.unavailable, 'the word list was not given');
  return KmApprovals(
    auth: KmAuthApi(c.api, clock: c.clock),
    connection: c.connection,
    words: words,
    account: c.account,
    memory: c.approvalMemory,
    // The phone asks its owner to show it is them. A browser has no screen lock to ask: the call comes from an extension page
    // only (the background checks the sender), with the vault open, from the person's own click on Approve.
    ownerCheck: (_) async => true,
    clock: c.clock,
  );
}

/// The requests to show: open ones under 15 minutes old, newest first.
Future<Object?> listApprovals(AccountContext c) async {
  final approvals = _approvals(c);
  final pending = await approvals.pending();
  return {
    // An account with nothing to prove with sends none: its sign-in has to be a recent one, which the server checks
    'needsProof': pending.isNotEmpty && await approvals.needsProof() == KmProofNeed.proof,
    // Ages are by the server's time either way; a clock far off is said
    'clockWrong': approvals.deviceClockWrong,
    'approvals': [
      for (final item in pending)
        {
          'id': item.id,
          // What the asking device calls itself, which it picks: left out when it says one of its words
          'deviceName': item.deviceName,
          'deviceKind': item.deviceKind,
          'ip': item.ip,
          // How often the words may still be wrong, and whether the request came back with another key
          'triesLeft': item.triesLeft,
          'keyChanged': item.keyChanged,
          'canApprove': item.canApprove,
          'ageSeconds': item.age.inSeconds,
          'createdAt': item.createdAt.millisecondsSinceEpoch,
          'expiresAt': item.expiresAt.millisecondsSinceEpoch,
        },
    ],
  };
}

Future<KmPendingApproval> _find(KmApprovals approvals, String id) async {
  for (final item in await approvals.pending()) {
    if (item.id == id) return item;
  }
  throw const CoreFailure(CoreFailure.notFound, 'the request is over or answered');
}

/// Approvals take turns, so two pages answering one request can't share a try.
Future<void> _approving = Future<void>.value();

/// Approves the request [id]: the root key sealed to its key. Refused before anything is sealed when [words] aren't the five
/// computed here. [proof] makes the fresh proof, for a server that wants one: only once the words are right, so a wrong word
/// opens no window and spends no proof.
Future<Object?> approveDevice(AccountContext c, String id, List<String> words, {Future<KmFreshProof?> Function()? proof}) {
  final next = _approving.then((_) async {
    final approvals = _approvals(c);
    final pending = await _find(approvals, id);
    await approvals.approve(pending, reason: 'browser', words: words, proof: proof == null ? null : KmFreshProof.later(proof));
    return const <String, Object?>{};
  });
  _approving = next.then<void>((_) {}, onError: (Object _) {});
  return next;
}

/// Lets new devices ask to be approved, or stops them. Stopping is free. Letting them again takes a fresh proof where the account
/// has something to prove with: the server refuses the change without one it wants.
Future<Object?> setDeviceRequests(AccountContext c, bool allow, {Future<KmFreshProof?> Function()? proof}) async {
  final fresh = allow ? await proof?.call() : null;
  final wire = await fresh?.resolve();
  await c.call('PATCH', '/account/profile', body: {'allowDeviceRequests': allow, 'proof': ?wire});
  return const <String, Object?>{};
}

/// Denies the request [id]: a refusal that carries no key.
Future<Object?> denyDevice(AccountContext c, String id) async {
  final approvals = _approvals(c);
  await approvals.deny(await _find(approvals, id));
  return const <String, Object?>{};
}

// One replacement of the vault key as the page sees it: where it stands, what it waits for, and what is handed over at its
// end (rotation_service.dart drives it).
import 'dart:async';

import 'package:klavidor_core/crypto/account/secret_key.dart' show KmSecretKeyV2;
import 'package:klavidor_core/features/sync/klavidor/km_fresh_proof.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmFlushedValues;
import 'package:klavidor_core/features/sync/klavidor/km_rotation.dart';

import 'page_watch.dart';

/// How long a question waits for a page that no longer asks where the rotation stands. A hidden tab's timers run about once a
/// minute, so this is several of those.
const rotationPagePatience = Duration(minutes: 3);

/// The same while the new kit and Secret Key are to be kept: a print dialog stops the page's timers for as long as it is open.
const rotationSavePatience = Duration(minutes: 30);

/// The rotation under way, or how the last one ended.
class RotationRun {
  RotationRun({this.page}) {
    watch = PageWatch(rotationPagePatience, release);
  }

  /// The page that runs it, and the one that is given the new kit and Secret Key.
  String? page;

  late final PageWatch watch;
  var running = true;
  var phase = 'plan';
  var done = 0;
  var total = 0;

  /// What it waits for: `save` (the new kit and Secret Key to keep) or `proof`.
  String? ask;
  KmRotationToSave? toSave;
  Completer<bool>? saved;
  String? proofUse;
  Completer<KmFreshProof?>? proof;

  /// The server did not take the proof given last.
  var proofRefused = false;

  /// A passkey's or security key's proof, asked only when the engine resolves it.
  KmFreshProof? Function() keyProof = () => null;

  KmRotationResult? result;
  String? error;

  /// The space a space's problem is about.
  String? space;

  /// By shared space, the items of it that don't open and stop it from moving to the new keys.
  var spaceItems = <String, List<Map<String, Object?>>>{};

  /// The items a problem is about.
  List<KmRotationItem> items = const [];

  /// A new kit or Secret Key was put on screen, and typed back.
  var shown = false;
  var typedBack = false;

  /// Only finishes the spaces of an earlier replacement: it says nothing of the kit or the Secret Key.
  var spacesOnly = false;

  /// What the replacement made.
  var newKit = false;
  var newSecretKey = false;

  List<String>? _kitPieces;
  KmSecretKeyV2? _secretKey;

  /// What the Secret Key's sheet names.
  Uri? server;
  var email = '';

  /// Completed once nothing of it goes on any more.
  final ended = Completer<void>();

  /// Puts [save] on screen and answers whether it was typed back. The note under [voidKey] that what is shown is good for
  /// nothing is written first, as a stopped worker leaves no time to write it, and goes once it was typed back. Nothing is
  /// shown once the run is no longer the [current] one.
  Future<bool> askToKeep(
    KmRotationToSave save, {
    required KmFlushedValues values,
    required String voidKey,
    required Object note,
    required bool Function() current,
  }) async {
    if (!current()) return false;
    await values.save(voidKey, note);
    await values.flush();
    if (!current()) return false;
    final waiting = saved = Completer<bool>();
    ask = 'save';
    toSave = save;
    shown = true;
    watch.seen(rotationSavePatience);
    final kept = await waiting.future;
    if (kept) {
      try {
        values.remove(voidKey);
        await values.flush();
      } catch (_) {
        // What was typed back stands; the note is said once more than needed
      }
    }
    return kept;
  }

  /// What was put on screen for a replacement that was then dropped, and so was never put in use.
  bool get droppedShown => !running && shown && !typedBack && error != null && error != 'unconfirmed';

  /// Keeps what the page has to show of [value], which it is given once. What was typed back before a run that finished is
  /// not shown again.
  void finish(KmRotationResult value) {
    newKit = value.kitPieces != null;
    newSecretKey = value.newSecretKey != null;
    if (!(value.stage == KmRotationStage.done && typedBack)) {
      _kitPieces = value.kitPieces;
      _secretKey = value.newSecretKey;
    }
    result = value;
  }

  /// The new kit and Secret Key, for the page [asking]: once, and to the page that runs it alone.
  ({List<String>? kitPieces, KmSecretKeyV2? secretKey}) take(String? asking) {
    if (page != null && asking != page) return (kitPieces: null, secretKey: null);
    final taken = (kitPieces: _kitPieces, secretKey: _secretKey);
    _kitPieces = null;
    _secretKey = null;
    return taken;
  }

  /// Lets go of whatever waits for the page: the rotation is told no.
  void release() {
    final waitingSave = saved;
    final waitingProof = proof;
    saved = null;
    proof = null;
    ask = null;
    toSave = null;
    watch.stop();
    if (waitingSave != null && !waitingSave.isCompleted) waitingSave.complete(false);
    if (waitingProof != null && !waitingProof.isCompleted) waitingProof.complete(null);
  }
}

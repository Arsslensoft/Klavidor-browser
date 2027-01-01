// How often each request to sign in was answered wrongly, and the key it was first seen with: sealed in the open vault, so a
// request keeps its tries when the screen is left or the background is stopped.
import 'package:klavidor_core/features/sync/klavidor/km_approvals.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmVaultValues;

const keyKlavidorApprovals = 'backmycodes_kemlock_approvals';

/// The last change of the record under way: each is a read, a change and a write of the whole of it, so they take turns.
Future<void> _last = Future<void>.value();

class KlavidorApprovalMemory implements KmApprovalMemory {
  KlavidorApprovalMemory(this.values, {this.flush});

  final KmVaultValues values;

  /// Writes what was saved to storage.
  final Future<void> Function()? flush;

  /// How long a request is remembered: far longer than one can be answered.
  static const _kept = Duration(days: 1);

  Future<Map<String, Object?>> _all() async {
    final stored = await values.load(keyKlavidorApprovals);
    return stored is Map<String, Object?> ? Map<String, Object?>.of(stored) : <String, Object?>{};
  }

  @override
  Future<KmApprovalSeen?> read(String accountId, String requestId) async {
    final entry = (await _all())['$accountId $requestId'];
    return entry is Map<String, Object?> ? KmApprovalSeen.fromJson(entry) : null;
  }

  @override
  Future<void> write(String accountId, String requestId, KmApprovalSeen seen) {
    final next = _last.then((_) async {
      final all = await _all();
      all.removeWhere((_, entry) {
        if (entry is! Map<String, Object?>) return true;
        return seen.seenAt.difference(KmApprovalSeen.fromJson(entry).seenAt) > _kept;
      });
      all['$accountId $requestId'] = seen.toJson();
      await values.save(keyKlavidorApprovals, all);
      await flush?.call();
    });
    _last = next.then<void>((_) {}, onError: (Object _) {});
    return next;
  }
}

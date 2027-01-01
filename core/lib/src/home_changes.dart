// A new home, or a new address, that the account's server names is taken only once the person agreed to it: the question is
// kept, sealed in the vault, until it is answered, since no screen may be open when a run meets it (the core's km_failover.dart).
import 'package:klavidor_core/features/sync/klavidor/km_failover.dart' show KmHomeChange;
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmFlushedValues;

const keyKlavidorHomeChange = 'backmycodes_kemlock_home_change';

class HomeChanges {
  HomeChanges(this.values);

  final KmFlushedValues values;

  /// The last read-change-write: each waits for the one before, so that none writes over what another added.
  static Future<void> _last = Future.value();

  static Future<T> _queued<T>(Future<T> Function() work) {
    final result = _last.then((_) => work());
    _last = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  Future<Map<String, Object?>> _read() async {
    final stored = await values.load(keyKlavidorHomeChange);
    return stored is Map<String, Object?> ? stored : const {};
  }

  static List<Object?> _list(Object? value) => value is List<Object?> ? value : const [];

  /// Whether [change] may be taken: true once the person agreed to it, false when they refused it, and false while they
  /// haven't said, with the question kept.
  Future<bool> agreed(KmHomeChange change) => _queued(() async {
    final record = await _read();
    if (_list(record['agreed']).contains(change.key)) return true;
    if (_list(record['refused']).contains(change.key)) return false;
    await _write({
      ...record,
      'pending': {
        'key': change.key,
        'oldHome': change.oldHome.toString(),
        'newHome': change.newHome.toString(),
        'added': [for (final address in change.added) address.toString()],
        'unbrokenChain': change.unbrokenChain,
      },
    });
    return false;
  });

  /// The question that waits, or null.
  Future<Map<String, Object?>?> pending() async {
    final pending = (await _read())['pending'];
    return pending is Map<String, Object?> ? pending : null;
  }

  /// Answers the question named [key]; false when another one waits by now, which the person has not seen.
  Future<bool> answer(String key, {required bool agree}) => _queued(() async {
    final record = await _read();
    final pending = record['pending'];
    if (pending is! Map<String, Object?> || pending['key'] != key) return false;
    final list = agree ? 'agreed' : 'refused';
    await _write(
      {
        ...record,
        list: [..._list(record[list]), key],
      }..remove('pending'),
    );
    return true;
  });

  void forget() => values.remove(keyKlavidorHomeChange);

  Future<void> _write(Map<String, Object?> record) async {
    await values.save(keyKlavidorHomeChange, record);
    await values.flush();
  }
}

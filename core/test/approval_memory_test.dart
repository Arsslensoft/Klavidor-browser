// The tries of a request to sign in are kept in the open vault, so a background that was stopped goes on counting.
import 'package:klavidor_core/features/sync/klavidor/km_approvals.dart';
import 'package:klavidor_extension_core/src/account/approval_memory.dart';
import 'package:test/test.dart';

import 'klavidor_pins_test.dart' show Values;

void main() {
  final now = DateTime.utc(2026, 1, 10, 12);
  KmApprovalSeen seen(DateTime at, int wrong) => KmApprovalSeen(keyHash: 'k', seenAt: at, wrong: wrong);

  test('is read by the next one made over the same values', () async {
    final values = Values();
    await Future.wait([
      KlavidorApprovalMemory(values).write('a', 'r1', seen(now, 2)),
      KlavidorApprovalMemory(values).write('a', 'r2', seen(now, 1)),
    ]);

    expect((await KlavidorApprovalMemory(values).read('a', 'r1'))?.wrong, 2);
    expect((await KlavidorApprovalMemory(values).read('a', 'r2'))?.wrong, 1);
    expect(await KlavidorApprovalMemory(values).read('b', 'r1'), isNull);
  });

  test('drops requests seen more than a day before', () async {
    final memory = KlavidorApprovalMemory(Values());
    await memory.write('a', 'old', seen(now.subtract(const Duration(days: 2)), 1));
    await memory.write('a', 'new', seen(now, 0));

    expect(await memory.read('a', 'old'), isNull);
    expect(await memory.read('a', 'new'), isNotNull);
  });
}

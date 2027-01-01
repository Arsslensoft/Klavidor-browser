import 'package:klavidor_extension_core/src/account/page_watch.dart';
import 'package:test/test.dart';

void main() {
  const patience = Duration(milliseconds: 200);

  test('a page that stops asking is taken to be gone, and one that asks is not', () async {
    var gone = 0;
    final watch = PageWatch(patience, () => gone++)..seen();
    for (var i = 0; i < 4; i++) {
      await Future<void>.delayed(patience ~/ 4);
      watch.seen();
    }
    expect(gone, 0);
    await Future<void>.delayed(patience * 2);
    expect(gone, 1);
  });

  test('nothing is told once nothing waits', () async {
    var gone = 0;
    PageWatch(patience, () => gone++)
      ..seen()
      ..stop();
    await Future<void>.delayed(patience * 2);
    expect(gone, 0);
  });
}

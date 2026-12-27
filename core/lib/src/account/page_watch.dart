// A question asked of a page waits only while the page is there to answer it.
import 'dart:async';

/// Calls [gone] once [seen] has not been called for [patience].
class PageWatch {
  PageWatch(this.patience, this.gone);

  final Duration patience;
  final void Function() gone;
  Timer? _timer;

  /// The page asked or answered just now, or a question was just put to it. [wait] is how long this one may take, when
  /// longer than usual.
  void seen([Duration? wait]) {
    _timer?.cancel();
    _timer = Timer(wait ?? patience, gone);
  }

  /// Nothing waits on the page any more.
  void stop() {
    _timer?.cancel();
    _timer = null;
  }
}

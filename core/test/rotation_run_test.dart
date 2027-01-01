// What one replacement of the vault key hands to the pages: the new kit and Secret Key once and to the page that runs it, and
// no to whatever still waits when it is let go of.
import 'dart:async';

import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmFlushedValues;
import 'package:klavidor_core/features/sync/klavidor/km_rotation.dart';
import 'package:klavidor_extension_core/src/account/rotation_run.dart';
import 'package:test/test.dart';

const finished = KmRotationResult(stage: KmRotationStage.spacesPending, keyVersion: 2, kitPieces: ['ONE', 'TWO']);

/// Values that keep what was flushed apart from what was only saved.
class _Values implements KmFlushedValues {
  final held = <String, Object?>{};
  var stored = <String, Object?>{};

  @override
  Future<Object?> load(String key) async => held[key];

  @override
  Future<void> save(String key, Object? value) async => held[key] = value;

  @override
  void remove(String key) => held.remove(key);

  @override
  Future<void> flush() async => stored = {...held};
}

void main() {
  test('the new kit is handed over once, and to the page that runs the replacement', () {
    final run = RotationRun(page: 'one')..finish(finished);

    expect(run.take('two').kitPieces, isNull);
    expect(run.take('one').kitPieces, ['ONE', 'TWO']);
    expect(run.take('one').kitPieces, isNull);
    expect(run.newKit, isTrue);
    expect(run.newSecretKey, isFalse);
  });

  test('what was typed back before a finished run is not shown again', () {
    final run = RotationRun(page: 'one')
      ..typedBack = true
      ..finish(const KmRotationResult(stage: KmRotationStage.done, keyVersion: 2, kitPieces: ['ONE']));

    expect(run.take('one').kitPieces, isNull);
    expect(run.newKit, isTrue);
  });

  test('what is shown to keep is noted as good for nothing before it is on screen, until it was typed back', () async {
    for (final typed in [true, false]) {
      final run = RotationRun();
      final values = _Values();
      final answer = run.askToKeep(
        (kitPieces: ['ONE'], secretKey: null),
        values: values,
        voidKey: 'void',
        note: 'dropped',
        current: () => true,
      );
      expect(run.ask, isNull);
      expect(values.stored, isEmpty);
      await pumpEventQueue();
      // What a worker stopped here leaves behind
      expect((run.ask, values.stored['void']), ('save', 'dropped'));

      run.saved!.complete(typed);
      expect(await answer, typed);
      expect(values.stored.containsKey('void'), !typed);
      run.watch.stop();
    }
  });

  test('letting go answers no, and what was on screen is then said to be good for nothing', () async {
    final run = RotationRun();
    final waiting = run.saved = Completer<bool>();
    run.shown = true;

    run.release();

    expect(await waiting.future, isFalse);
    run
      ..running = false
      ..error = 'rotationCancelled';
    expect(run.droppedShown, isTrue);
    run.error = 'unconfirmed';
    expect(run.droppedShown, isFalse);
    run
      ..error = 'rotationCancelled'
      ..typedBack = true;
    expect(run.droppedShown, isFalse);
  });
}

// Changing an item's type through the core's calls (docs/change-item-type.md in Klavidor-core): what an item can become, the draft
// its new type's form takes, the save that moves the old item away with its links, Undo, and the items that may not change.
import 'dart:async';
import 'dart:convert';

import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/tools_service.dart' show listsWith;
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Map<String, Object?> ref(String kind, String id) => {'kind': kind, 'id': id};

Map<String, Object?> from(String kind, String id, String to) => {'ref': ref(kind, id), 'to': to, 'labels': <String, Object?>{}};

const codes = 'aaaa-1111\nbbbb-2222\ncccc-3333';

Future<String> addNote(CoreService core, String title, String text, {List<Map<String, Object?>> links = const []}) async =>
    (await object(core, 'saveNote', [
          null,
          {'title': title, 'text': text, 'links': links},
        ]))['id']!
        as String;

/// Saves the note [id] as recovery codes, as the form does that changes nothing.
Future<Map<String, Object?>> toCodes(CoreService core, String id) async {
  final draft = await object(core, 'convertDraft', [from('note', id, 'backupCodes')]);
  return object(core, 'convertSave', [
    {...from('note', id, 'backupCodes'), 'seen': draft['seen'], 'input': draft['backupCodes']},
  ]);
}

void main() {
  late CoreService core;

  setUp(() async {
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
  });

  group('a note of recovery codes', () {
    test('is offered as recovery codes first, and its draft saves nothing', () async {
      final id = await addNote(core, 'Orbit recovery codes', codes);
      final targets = await list(core, 'convertTargets', [ref('note', id)]);
      expect(targets.first, {'kind': 'backupCodes', 'suggested': true});

      final draft = await object(core, 'convertDraft', [from('note', id, 'backupCodes')]);
      final service = draft['backupCodes']! as Map<String, Object?>;
      expect(service['name'], 'Orbit');
      expect(service['text'], codes);
      expect(draft['asks'], isFalse);
      expect(core.vault.lists.notes.single.trashedAt, isNull);
      expect(core.vault.lists.backupServices, isEmpty);
    });

    test('becomes a service, the note goes to the Trash, and Undo brings it back', () async {
      final id = await addNote(core, 'Orbit recovery codes', codes);
      final done = await toCodes(core, id);

      final made = core.vault.lists.backupServices.single;
      expect(done['ref'], ref('backup-codes', made.id));
      expect([for (final code in made.codes) code.code], ['aaaa-1111', 'bbbb-2222', 'cccc-3333']);
      expect((await list(core, 'trash')).map((item) => item['id']), [id]);
      expect(await list(core, 'notes'), isEmpty);

      await core.call('convertUndo', [done['undo']]);
      expect(core.vault.lists.backupServices, isEmpty);
      expect(await list(core, 'trash'), isEmpty);
      expect((await list(core, 'notes')).single['id'], id);
      await expectLater(core.call('convertUndo', [done['undo']]), failure(CoreFailure.notFound));
    });

    test('takes its links with it, both ways, and Undo puts them back', () async {
      final other = await addNote(core, 'Account', 'words');
      final id = await addNote(core, 'Orbit recovery codes', codes, links: [ref('note', other)]);
      final done = await toCodes(core, id);
      final made = core.vault.lists.backupServices.single;
      expect(await list(core, 'linkedItems', [ref('note', other)]), [containsPair('ref', ref('backup-codes', made.id))]);
      expect(await list(core, 'linkedItems', [done['ref']]), [containsPair('ref', ref('note', other))]);

      await core.call('convertUndo', [done['undo']]);
      expect(await list(core, 'linkedItems', [ref('note', other)]), [containsPair('ref', ref('note', id))]);
    });
  });

  test('an item changed while its form is open is not converted from what it was', () async {
    final id = await addNote(core, 'Orbit recovery codes', codes);
    final draft = await object(core, 'convertDraft', [from('note', id, 'backupCodes')]);
    await core.call('saveNote', [
      id,
      {'title': 'Orbit recovery codes', 'text': '$codes\ndddd-4444'},
    ]);
    await expectLater(
      core.call('convertSave', [
        {...from('note', id, 'backupCodes'), 'seen': draft['seen'], 'input': draft['backupCodes']},
      ]),
      failure(CoreFailure.stale),
    );
    expect(core.vault.lists.backupServices, isEmpty);

    final again = await object(core, 'convertDraft', [from('note', id, 'backupCodes')]);
    expect(again['seen'], isNot(draft['seen']));
    expect((again['backupCodes']! as Map<String, Object?>)['text'], contains('dddd-4444'));
  });

  group('recovery codes, which have no Trash,', () {
    Future<String> addService() async {
      final id = await addNote(core, 'Orbit recovery codes', codes);
      await toCodes(core, id);
      await core.call('emptyTrash');
      return core.vault.lists.backupServices.single.id;
    }

    test('are deleted or kept as the person says', () async {
      final id = await addService();
      final draft = await object(core, 'convertDraft', [from('backup-codes', id, 'note')]);
      expect(draft['asks'], isTrue);
      final input = draft['note'];
      await expectLater(
        core.call('convertSave', [
          {...from('backup-codes', id, 'note'), 'seen': draft['seen'], 'input': input},
        ]),
        failure(CoreFailure.invalid),
      );

      await core.call('convertSave', [
        {...from('backup-codes', id, 'note'), 'seen': draft['seen'], 'input': input, 'old': 'keep'},
      ]);
      expect(core.vault.lists.backupServices.single.id, id);
      expect(core.vault.lists.notes.where((note) => note.trashedAt == null), hasLength(1));
    });

    test('are gone once deleted, until Undo', () async {
      final id = await addService();
      final draft = await object(core, 'convertDraft', [from('backup-codes', id, 'note')]);
      final done = await object(core, 'convertSave', [
        {...from('backup-codes', id, 'note'), 'seen': draft['seen'], 'input': draft['note'], 'old': 'delete'},
      ]);
      expect(core.vault.lists.backupServices, isEmpty);

      await core.call('convertUndo', [done['undo']]);
      expect(core.vault.lists.backupServices.single.id, id);
    });
  });

  group('deleting an original', () {
    /// Recovery codes, the only copy of them, and the arguments that make them a note and delete them.
    Future<(String, Map<String, Object?>)> deletion() async {
      final note = await addNote(core, 'Orbit recovery codes', codes);
      await toCodes(core, note);
      await core.call('emptyTrash');
      final id = core.vault.lists.backupServices.single.id;
      final draft = await object(core, 'convertDraft', [from('backup-codes', id, 'note')]);
      return (id, {...from('backup-codes', id, 'note'), 'seen': draft['seen'], 'input': draft['note'], 'old': 'delete'});
    }

    test('writes the new item before the original goes', () async {
      final (_, save) = await deletion();
      final written = <String>[];
      core.vault.beforeWrite = (kind) async => written.add(kind);
      final done = await object(core, 'convertSave', [save]);
      expect(written, ['notes', 'backupServices']);
      expect(done.containsKey('originalKept'), isFalse);
    });

    test('keeps both and says so when the original can not be removed, and Undo takes the new one away', () async {
      final (id, save) = await deletion();
      core.vault.beforeWrite = (kind) async {
        if (kind == 'backupServices') throw StateError('the store is full');
      };
      final done = await object(core, 'convertSave', [save]);
      expect(done['originalKept'], isTrue);
      expect(core.vault.lists.backupServices.single.id, id);
      expect(await list(core, 'notes'), hasLength(1));

      core.vault.beforeWrite = null;
      await core.call('convertUndo', [done['undo']]);
      expect(core.vault.lists.backupServices.single.id, id);
      expect(await list(core, 'notes'), isEmpty);
    });

    test('leaves an original changed in between, with its change, through Undo too', () async {
      final (id, save) = await deletion();
      var changed = false;
      core.vault.beforeWrite = (kind) async {
        if (changed) return;
        changed = true;
        // Waits its turn: it lands after the new item is written and before the original is removed
        unawaited(
          core.vault.saveChanged(
            (held) => listsWith(held, backupServices: [for (final item in held.backupServices) item.copyWith(note: 'kept')]),
          ),
        );
      };
      final done = await object(core, 'convertSave', [save]);
      expect(done['originalKept'], isTrue);

      await core.call('convertUndo', [done['undo']]);
      expect(core.vault.lists.backupServices.single.id, id);
      expect(core.vault.lists.backupServices.single.note, 'kept');
    });
  });

  test('a key made a note becomes a key again, the one in the Trash not counting as held', () async {
    final made = await object(core, 'generateKey', [
      {'kind': 'ssh', 'algorithm': 'ed25519', 'name': 'laptop'},
    ]);
    Future<Map<String, Object?>> change(String kind, String id, String to) async {
      final draft = await object(core, 'convertDraft', [from(kind, id, to)]);
      return object(core, 'convertSave', [
        {...from(kind, id, to), 'seen': draft['seen'], 'input': draft[to]},
      ]);
    }

    final note = (await change('ssh-key', made['id']! as String, 'note'))['ref']! as Map<String, Object?>;
    final noteId = note['id']! as String;
    final draft = await object(core, 'convertDraft', [from('note', noteId, 'key')]);
    expect((draft['key']! as Map<String, Object?>).containsKey('held'), isFalse);

    final back = (await change('note', noteId, 'key'))['ref']! as Map<String, Object?>;
    expect((await list(core, 'keys')).single['id'], back['id']);
  });

  test('two addresses of one host both stay when a login becomes a code or recovery codes', () async {
    // The default rule keeps a host alone, so the login holds each address whole under a rule that reads all of it
    const addresses = ['https://orbit.test/admin', 'https://orbit.test/shop'];
    for (final to in ['code', 'backupCodes']) {
      final login =
          (await object(core, 'saveLogin', [
                null,
                {
                  'name': 'Orbit $to',
                  'username': 'sam',
                  'password': 'Hunter2-hunter2',
                  'websites': <String>[],
                  'websiteRules': [
                    for (final uri in addresses) {'uri': uri, 'match': 'exact'},
                  ],
                  'note': 'totp: JBSWY3DPEHPK3PXP\n$codes',
                },
              ]))['id']!
              as String;
      final draft = await object(core, 'convertDraft', [from('login', login, to)]);
      final shown = draft[to]! as Map<String, Object?>;
      // The website box is read only: the save says nothing of it
      expect(shown['website'], addresses.join(', '));
      final input = to == 'code' ? {'name': 'Orbit'} : {'name': shown['name'], 'text': shown['text']};
      await core.call('convertSave', [
        {...from('login', login, to), 'seen': draft['seen'], 'input': input},
      ]);
    }
    expect([for (final rule in core.vault.lists.accounts.single.rules) rule.uri], addresses);
    expect([for (final rule in core.vault.lists.backupServices.single.rules) rule.uri], addresses);
  });

  group('a login', () {
    test('made from a note keeps the password re-prompt, and no list holds its password', () async {
      final id = await addNote(core, 'Orbit', 'username: sam\npassword: Hunter2-hunter2');
      await core.call('setItemReprompt', [ref('note', id), true]);
      final draft = await object(core, 'convertDraft', [from('note', id, 'login')]);
      expect(draft['reprompt'], isTrue);
      final login = draft['login']! as Map<String, Object?>;
      expect(login['password'], 'Hunter2-hunter2');

      await core.call('convertSave', [
        {...from('note', id, 'login'), 'seen': draft['seen'], 'input': login},
      ]);
      final logins = await list(core, 'logins');
      expect(logins.single['reprompt'], isTrue);
      expect(jsonEncode(logins), isNot(contains('Hunter2-hunter2')));
    });
  });

  group('an item that asks for the vault password again', () {
    test('is not made a key or a contact, which can not ask for it', () async {
      final made = await object(core, 'generateKey', [
        {'kind': 'ssh', 'algorithm': 'ed25519', 'name': 'laptop'},
      ]);
      final exported = await object(core, 'exportKey', [
        {'id': made['id'], 'purpose': 'show'},
      ]);
      await core.call('deleteKey', [made['id']]);
      final id = await addNote(core, 'Server', '${exported['text']}');

      Future<List<Object?>> offered() async => [
        for (final target in await list(core, 'convertTargets', [ref('note', id)])) target['kind'],
      ];
      expect(await offered(), containsAll(['key', 'contact']));

      await core.call('setItemReprompt', [ref('note', id), true]);
      final kinds = await offered();
      expect(kinds, isNot(contains('key')));
      expect(kinds, isNot(contains('contact')));
      expect(kinds, contains('login'));
      for (final to in ['key', 'contact']) {
        await expectLater(core.call('convertDraft', [from('note', id, to)]), failure(CoreFailure.invalid));
      }
    });
  });

  group('an item that may not change', () {
    test('has no type to change to and gives no draft', () async {
      final id = await addNote(core, 'Shared', codes);
      core.vault.editGuard = (space, entry) => throw const CoreFailure('space_readOnly', 'read only');
      expect(await core.call('convertTargets', [ref('note', id)]), isEmpty);
      await expectLater(core.call('convertDraft', [from('note', id, 'backupCodes')]), failure('space_readOnly'));
    });

    test('is one in the Trash', () async {
      final id = await addNote(core, 'Old', codes);
      await core.call('deleteNote', [id]);
      expect(await core.call('convertTargets', [ref('note', id)]), isEmpty);
      await expectLater(core.call('convertDraft', [from('note', id, 'backupCodes')]), failure(CoreFailure.notFound));
    });
  });
}

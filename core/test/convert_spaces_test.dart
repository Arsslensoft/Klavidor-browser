// Changing the type of a shared item: a safe code leaves its type only where it may leave its space, and an item that holds what is
// masked (a login, a safe code, any item with a hidden field) none at all where a grant hides passwords from some member, who would
// read the secret in the new item.
import 'package:klavidor_core/features/spaces/space_state.dart';
import 'package:klavidor_core/models/safe_code.dart';
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/tools_service.dart' show listsWith;
import 'package:test/test.dart';

import 'chain_kit.dart';
import 'support.dart';

const password = 'correct horse battery staple';

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

void main() {
  final space = uuid(0x5a);
  final alice = Person(1); // Owner
  final bob = Person(2); // Member: edit on everyone
  final gus = Person(4); // Member: view-hide-passwords on everyone
  final everyone = uuid(0xe0);
  const spaceKey = KeyRef.space();
  final everyoneKey = KeyRef.collection(everyone);

  SpaceState chain({bool hidden = false, bool exports = true}) {
    final builder = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob, grants: {everyone: CollectionPermission.edit})
      ..confirm(alice, bob)
      ..seal(alice, [spaceKey, everyoneKey]);
    // Export is on until a record turns it off, and a record that says what already holds is refused
    if (!exports) builder.policies(alice, {'disableExport': true});
    if (hidden) {
      builder
        ..invite(alice, gus, grants: {everyone: CollectionPermission.viewHidePasswords})
        ..confirm(alice, gus)
        ..seal(alice, [spaceKey, everyoneKey]);
    }
    return builder.state;
  }

  late CoreService core;
  late String login;
  late String plain;
  late String masked;
  final safeCode = uuid(0x51);

  setUp(() async {
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    final made =
        (await core.call('saveLogin', [
              null,
              {'name': 'Orbit', 'username': 'sam', 'password': 'Hunter2-hunter2', 'websites': <String>[]},
            ]))!
            as Map<String, Object?>;
    login = made['id']! as String;
    Future<String> note(String title, List<Map<String, Object?>> fields) async =>
        ((await core.call('saveNote', [
                  null,
                  {'title': title, 'text': 'words', 'fields': fields},
                ]))!
                as Map<String, Object?>)['id']!
            as String;
    plain = await note('Plain', const []);
    masked = await note('Alarm', [
      {'name': 'Code', 'kind': 'hidden', 'value': '4711'},
    ]);
    // As a sync leaves them: in the space
    await core.vault.applyReshaped(
      (held) => listsWith(
        held,
        logins: [for (final item in held.logins) item.inSpace(space)],
        notes: [for (final item in held.notes) item.copyWith(spaceId: space)],
        safeCodes: [
          SafeCode(id: safeCode, name: 'Family', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', spaceId: space, addedAt: 1, updatedAt: 1),
        ],
      ),
    );
  });

  void report(SpaceState state) => core.sync.spaces.report(
    space,
    bob.id,
    state,
    collections: {
      for (final id in [login, safeCode, plain, masked]) id: everyone,
    },
  );

  Future<List<Object?>> offered(String kind, String id) async => [
    for (final target
        in (await core.call('convertTargets', [
              {'kind': kind, 'id': id},
            ]))!
            as List<Object?>)
      (target! as Map<String, Object?>)['kind'],
  ];

  Future<Object?> draft(String kind, String id) => core.call('convertDraft', [
    {
      'ref': {'kind': kind, 'id': id},
      'to': 'note',
      'labels': <String, Object?>{},
    },
  ]);

  test('a shared login and safe code change their type where nothing is hidden from anyone', () async {
    report(chain());
    expect(await offered('login', login), contains('note'));
    expect(await offered('safe-code', safeCode), ['note']);
  });

  test('a safe code of a space that forbids exports stays one', () async {
    report(chain(exports: false));
    expect(await offered('safe-code', safeCode), isEmpty);
    await expectLater(draft('safe-code', safeCode), failure('space_safeCodeStays'));
    expect(await offered('login', login), contains('note'));
  });

  test('neither changes its type where a grant hides passwords from a member', () async {
    report(chain(hidden: true));
    expect(await offered('login', login), isEmpty);
    expect(await offered('safe-code', safeCode), isEmpty);
    await expectLater(draft('login', login), failure('space_hidden'));
  });

  test('an item with a hidden field changes no type where a grant hides passwords, and one without does', () async {
    report(chain());
    expect(await offered('note', masked), contains('login'));

    report(chain(hidden: true));
    expect(await offered('note', masked), isEmpty);
    await expectLater(draft('note', masked), failure('space_hidden'));
    expect(await offered('note', plain), contains('login'));
  });

  test('neither changes its type while the chain can not be read', () async {
    expect(await offered('login', login), isEmpty);
    expect(await offered('safe-code', safeCode), isEmpty);
  });
}

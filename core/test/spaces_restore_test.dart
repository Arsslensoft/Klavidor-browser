// A space whose server was restored from a backup: what is compared again (`restoredContact`), as the phone does it, and the way
// on from there to the stored anchor. The preview and the acceptance are Klavidor-core's (`restorePreview`,
// `acceptRestoredChain`) and tested there.
import 'package:klavidor_core/features/spaces/space_contact.dart';
import 'package:klavidor_core/features/spaces/space_restore.dart' show ChainRestore;
import 'package:klavidor_core/features/spaces/space_state.dart';
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/spaces_service.dart';
import 'package:test/test.dart';

import 'space_chain_kit.dart';
import 'space_server_kit.dart';

void main() {
  final alice = Person(1); // the maker, an Owner
  final bob = Person(2);
  final space = uuid(100);

  test('the maker compares someone after a restore, where first contact compared nobody', () {
    // Bob, an admin, signed a record of his own after he was confirmed: his keys show something of the space
    final chain = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob, role: SpaceRole.admin)
      ..confirm(alice, bob)
      ..invite(bob, Person(3));
    final state = chain.state;
    final first = firstContact(state: state, chain: chain.entries, account: alice.id);
    expect(first.kind, ContactKind.creator);

    final restored = restoredContact(first, state, chain.entries, alice.id);
    expect(restored.kind, ContactKind.pickOwner);
    expect(restored.candidates, [bob.id]);
  });

  test('a member is offered the Owners', () {
    final chain = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob)
      ..confirm(alice, bob);
    final restored = restoredContact(const FirstContact(kind: ContactKind.vouched), chain.state, chain.entries, bob.id);
    expect(restored.kind, ContactKind.pickOwner);
    expect(restored.candidates, [alice.id]);
  });

  test('alone in the space, or with a member who signed nothing, there is nobody to compare with', () {
    for (final chain in [
      ChainBuilder(space)..create(alice),
      ChainBuilder(space)
        ..create(alice)
        ..invite(alice, bob)
        ..confirm(alice, bob),
    ]) {
      final restored = restoredContact(const FirstContact(kind: ContactKind.creator), chain.state, chain.entries, alice.id);
      expect(restored.kind, ContactKind.pickOwner);
      expect(restored.candidates, isEmpty);
    }
  });

  test('a comparison that was due anyway stays as it was', () {
    final chain = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob)
      ..confirm(alice, bob);
    final first = firstContact(state: chain.state, chain: chain.entries, account: bob.id);
    expect(first.kind, ContactKind.compare);
    expect(restoredContact(first, chain.state, chain.entries, bob.id), same(first));
  });

  group('a restored space with nobody to compare with', () {
    late SpaceWorld world;
    setUpAll(() async => world = await SpaceWorld.make());

    /// The service over [rig] with an accepted restore and no anchor: the chain waits to be compared again.
    Future<({SpacesService spaces, Future<bool> Function() stored})> restored(SpaceRig rig) async {
      rig.anchor = null;
      final (:core, :spaces, host: _) = await world.over(rig);
      final session = core.vault.session!;
      await core.sync.anchors.restore(SpaceWorld.space, ChainRestore(seq: 40, link: hash32(), at: rig.nowMs), session);
      return (
        spaces: spaces,
        stored: () async {
          final anchors = await core.sync.anchors.load(session);
          return anchors.of(SpaceWorld.space) != null && anchors.hasCompared(SpaceWorld.space);
        },
      );
    }

    test('is accepted by the person where their own key vouches, down to the stored anchor', () async {
      final (:spaces, :stored) = await restored(await world.newRig());
      final shown = await spaces.contact(SpaceWorld.space);
      expect((shown['kind'], shown['restored'], shown['nobody'], shown['elsewhere']), ('pickOwner', true, true, null));
      expect(await stored(), isFalse);

      await spaces.trust(SpaceWorld.space);

      expect(await stored(), isTrue);
    });

    test('is not accepted where nothing vouches for what the server holds', () async {
      final rig = await world.newRig(invited: true);
      // Bob made the space, confirmed this account and left: this account signed nothing of it
      rig.chain
        ..confirm(world.bob, world.alice)
        ..role(world.bob, world.alice, SpaceRole.owner)
        ..remove(world.bob, world.bob, replace: [const KeyRef.space(), KeyRef.collection(SpaceWorld.everyone)]);
      final (:spaces, :stored) = await restored(rig);
      final shown = await spaces.contact(SpaceWorld.space);
      expect((shown['nobody'], shown['elsewhere']), (true, true));

      await expectLater(
        spaces.trust(SpaceWorld.space),
        throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'space_restoredElsewhere')),
      );
      expect(await stored(), isFalse);
    });
  });
}

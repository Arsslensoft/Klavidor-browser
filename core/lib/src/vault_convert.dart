// Changing an item's type: the types an item can become, the new item as its target's form takes it, the save (the new item added and
// the old one moved to the Trash, deleted or kept, with the links moved, in one write) and Undo. The mapping is Klavidor-core's
// (features/convert). This part of the vault service holds what the browser adds: who may, what the form writes over the draft, and what
// this browser keeps by id. A secret leaves here only in a draft, for the form that shows it, and never in an error.
part of 'vault_service.dart';

/// The change of type made last, kept for its Undo: the new item, the old one's id, and each entry the change touched, as it was and as
/// it was written (null: deleted). Kept in memory only, and gone when the vault locks.
class _Conversion {
  const _Conversion(this.created, this.source, this.touched);

  final VaultEntry<Object?> created;
  final String source;
  final List<({VaultEntry<Object?> was, VaultEntry<Object?>? written})> touched;
}

/// An entry's place in the lists: an id is one entry's among those of its own class.
(Type, String) _placeOf(VaultEntry<Object?> entry) => (entry.runtimeType, entry.id);

bool _sameEntry(VaultEntry<Object?> a, VaultEntry<Object?> b) => canonical(a.toJson()) == canonical(b.toJson());

/// [lists] with [entry] added to the list of its kind, at the place [at] or at the end.
Lists _listsAdding(Lists lists, VaultEntry<Object?> entry, {int? at}) {
  List<T> add<T extends VaultEntry<T>>(List<T> list, T item) => [...list]..insert(at == null || at > list.length ? list.length : at, item);
  return Lists(
    accounts: entry is OtpAccount ? add(lists.accounts, entry) : lists.accounts,
    backupServices: entry is BackupService ? add(lists.backupServices, entry) : lists.backupServices,
    keys: entry is VaultKey ? add(lists.keys, entry) : lists.keys,
    notes: entry is SecureNote ? add(lists.notes, entry) : lists.notes,
    passkeys: lists.passkeys,
    keyAccounts: lists.keyAccounts,
    contacts: entry is Contact ? add(lists.contacts, entry) : lists.contacts,
    logins: entry is Login ? add(lists.logins, entry) : lists.logins,
    cards: entry is PaymentCard ? add(lists.cards, entry) : lists.cards,
    identities: entry is Identity ? add(lists.identities, entry) : lists.identities,
    files: lists.files,
    safeCodes: entry is SafeCode ? add(lists.safeCodes, entry) : lists.safeCodes,
    settings: lists.settings,
  );
}

/// [lists] without [gone], its links and everyone else's left as they are.
Lists _listsWithout(Lists lists, VaultEntry<Object?> gone) {
  List<T> drop<T extends VaultEntry<T>>(List<T> list) => [
    for (final item in list)
      if (gone is! T || item.id != gone.id) item,
  ];
  return Lists(
    accounts: drop(lists.accounts),
    backupServices: drop(lists.backupServices),
    keys: drop(lists.keys),
    notes: drop(lists.notes),
    passkeys: lists.passkeys,
    keyAccounts: lists.keyAccounts,
    contacts: drop(lists.contacts),
    logins: drop(lists.logins),
    cards: drop(lists.cards),
    identities: drop(lists.identities),
    files: lists.files,
    safeCodes: drop(lists.safeCodes),
    settings: lists.settings,
  );
}

/// The entry a page names. The keys screens call every key a `key`, whatever it holds.
VaultEntry<Object?>? _named(Lists lists, ItemRef ref) =>
    findEntry(lists, ref.kind, ref.id) ?? (ref.kind == 'key' ? lists.keys.where((key) => key.id == ref.id).firstOrNull : null);

extension VaultConversion on VaultService {
  /// Why the item [entry] can't change its type here, or null when it can: a passkey, a file, an account on a security key, an item
  /// of a space this account may only read, or one whose secrets it may not see.
  CoreFailure? _convertRefusal(VaultEntry<Object?> entry) {
    final kind = convertKindOf(entry);
    if (kind == null || kind == ConvertKind.passkey || kind == ConvertKind.file) {
      return const CoreFailure(CoreFailure.invalid, 'this item has no other type');
    }
    try {
      editGuard?.call(entry.spaceId, entry.id);
    } on CoreFailure catch (failure) {
      return failure;
    }
    if ((entry is Login && _hidden(entry)) || ((entry is Login || entry is SafeCode) && _secretsHidden(entry))) {
      return const CoreFailure('space_hidden', 'an item whose secrets are hidden');
    }
    final shared = entry.spaceId?.isNotEmpty ?? false;
    // A safe code's secret makes the words: one that may not leave its space doesn't become a note, which can be moved out
    if (entry is SafeCode && shared && !(safeCodeOut?.call(entry.spaceId, entry.id) ?? false)) {
      return const CoreFailure('space_safeCodeStays', 'a safe code that may not leave');
    }
    // What such a member sees masked may not be masked in another type: where a grant hides passwords, they would read it after a sync
    if (shared && _holdsMasked(entry) && (hiddenFromSomeone?.call(entry.spaceId, entry.id) ?? true)) {
      return const CoreFailure('space_hidden', 'an item whose secrets a space hides from a member');
    }
    return null;
  }

  /// Whether [entry] holds what a member whose grant hides passwords sees masked: a login's password, a safe code's secret, or any
  /// item's hidden custom field.
  bool _holdsMasked(VaultEntry<Object?> entry) =>
      entry is Login || entry is SafeCode || VaultLinks(this)._fieldsOf(entry).any((field) => field.kind == CustomFieldKind.hidden);

  /// The item [ref] (an `ItemRef`) outside the Trash, which may change its type.
  VaultEntry<Object?> _convertSource(Object? ref) {
    requireSession();
    final entry = _named(live, parseRef(ref)) ?? (throw const CoreFailure(CoreFailure.notFound, 'no such item'));
    if (_convertRefusal(entry) case final refusal?) throw refusal;
    return entry;
  }

  ConvertKind _convertKind(Object? name) =>
      ConvertKind.values.where((kind) => kind.name == name).firstOrNull ??
      (throw const CoreFailure(CoreFailure.invalid, 'no such kind of item'));

  /// Whether [entry] asks for the vault password again, which this browser keeps beside the items: the core then makes it no key and
  /// no contact, which can't ask.
  bool _asksAgain(VaultEntry<Object?> entry) => itemHasReprompt(itemKindOf(entry), entry.id);

  /// What the item [ref] can become, the types recognised in its content first; none for an item that can't change its type.
  Future<List<Map<String, Object?>>> convertTargetViews(Object? ref) async {
    requireSession();
    final entry = _named(live, parseRef(ref));
    if (entry == null || _convertRefusal(entry) != null) return const [];
    return [
      for (final target in await convertTargets(entry, reprompt: _asksAgain(entry)))
        {'kind': target.kind.name, 'suggested': target.suggested},
    ];
  }

  /// [source] as the core makes it a [to], with the id [id]. The labels are the page's, by the core's keys.
  Future<Converted> _converted(VaultEntry<Object?> source, ConvertKind to, Map<String, Object?> args, String id) async {
    final labels = args['labels'] is Map<String, Object?> ? args['labels']! as Map<String, Object?> : const <String, Object?>{};
    final passphrase = asString(args['passphrase']);
    try {
      return await convertEntry(
        source,
        to,
        id: id,
        now: nowMs,
        label: (key) => switch (labels[key]) {
          final String label when label.isNotEmpty => label,
          _ => key,
        },
        passphrase: passphrase.isEmpty ? null : passphrase,
        reprompt: _asksAgain(source),
      );
    } on ConvertException catch (error) {
      throw CoreFailure(switch (error.problem) {
        ConvertProblem.notConvertible => CoreFailure.invalid,
        ConvertProblem.nothingFound => 'convertNothingFound',
        ConvertProblem.passphraseNeeded => 'keyPassphraseNeeded',
        ConvertProblem.wrongPassphrase => 'keyWrongPassphrase',
      }, 'the item can not become that');
    }
  }

  /// What says whether [entry] is still as a draft read it: a hash of its body, which itself never leaves here for this.
  String _seen(VaultEntry<Object?> entry) => sha256.convert(utf8.encode(canonical(entry.toJson()))).toString();

  /// The new item the item `ref` would become as a `to`, as that type's form takes it, secrets too, saving nothing: what the form
  /// shows (under the name of the target), the custom fields with their values, and the notices to say on top.
  Future<Map<String, Object?>> convertDraft(Map<String, Object?> args) async {
    final source = _convertSource(args['ref']);
    final to = _convertKind(args['to']);
    final converted = await _converted(source, to, args, newUuid());
    final entry = converted.entry;
    return {
      'kind': to.name,
      // The save says it again: an item changed while the form is open is not converted from what it was
      'seen': _seen(source),
      'notices': [for (final notice in converted.notices) notice.name],
      // Recovery codes and contacts have no Trash: saving asks what becomes of the original
      'asks': (source is BackupService || source is Contact) && !converted.notices.contains(ConvertNotice.filesStay),
      'fields': [
        for (final field in VaultLinks(this)._fieldsOf(entry))
          if (field.isEditable)
            {'name': field.name, 'kind': fieldKindName(field.kind), 'value': field.value, 'adminField': ?field.adminField},
      ],
      'pinned': _pinnedOf(entry),
      'reprompt': itemHasReprompt(itemKindOf(source), source.id) && VaultService._repromptKinds.contains(itemKindOf(entry)),
      to.name: _draftOf(entry),
    };
  }

  bool _pinnedOf(VaultEntry<Object?> entry) => switch (entry) {
    final Login item => item.pinned == true,
    final SecureNote item => item.isPinned,
    final PaymentCard item => item.pinned == true,
    final Identity item => item.pinned == true,
    _ => false,
  };

  Map<String, Object?> _draftOf(VaultEntry<Object?> entry) {
    final now = platform.clock();
    return switch (entry) {
      final Login login => {
        'name': login.name,
        'username': login.username ?? '',
        'password': login.password ?? '',
        'websites': shownSites(login.rules),
        'websiteRules': ruleViews(login.rules),
        'note': ?login.note,
      },
      final SecureNote note => {'title': note.title, 'text': note.text},
      final PaymentCard card => cardFull(card, order: 0, now: now),
      final Identity identity => identityFull(identity, order: 0, now: now),
      // What the add form shows of a code found: never its secret, which stays here
      final OtpAccount code => {
        'issuer': _shownCode(code),
        'account': code.label,
        if (code.rules.isNotEmpty) 'website': _sitesOf(code.rules),
        'note': ?code.note,
        // The same account is saved already
        if (_heldCode(code) case final held?) 'existing': _codeView(held, live.accounts.indexOf(held)),
      },
      final BackupService service => {
        'name': service.serviceName,
        'text': [for (final code in service.codes) code.code].join('\n'),
        'note': ?service.note,
        if (service.rules.isNotEmpty) 'website': _sitesOf(service.rules),
      },
      final Contact contact => {
        'name': contact.name,
        'company': ?contact.company,
        'email': ?contact.email,
        'phone': ?contact.phone,
        'address': ?contact.address,
        'note': ?contact.note,
      },
      final VaultKey key => _keyDraftOf(key),
      _ => throw const CoreFailure(CoreFailure.invalid, 'this kind of item has no form'),
    };
  }

  String _shownCode(OtpAccount code) => code.name ?? code.issuer;

  /// The websites a draft carries, for a form that has no box for them: each address as it is, two of one host too.
  String _sitesOf(List<WebsiteRule> rules) => [for (final rule in rules) rule.host ?? rule.uri].join(', ');

  OtpAccount? _heldCode(OtpAccount code) => live.accounts
      .where((held) => held.issuer == code.issuer && comparableSecret(held.secret) == comparableSecret(code.secret))
      .firstOrNull;

  VaultKey? _heldKey(VaultKey key) {
    final identity = keyIdentity(key);
    return live.keys.where((held) => keyIdentity(held) == identity).firstOrNull;
  }

  /// What the import key form says of a key before it is added. The private half stays here.
  Map<String, Object?> _keyDraftOf(VaultKey key) {
    final parsed = parsedKeyOf(key);
    var fingerprint = '';
    try {
      fingerprint = crypto.keyFingerprint(parsed)?.text ?? '';
    } on crypto.KeyFormatException {
      // A key with no fingerprint this code can work out
    } on ArgumentError {
      // An algorithm this code doesn't read
    }
    final held = _heldKey(key);
    final warnings = crypto.warningsForParsedKey(parsed, now: DateTime.fromMillisecondsSinceEpoch(nowMs, isUtc: true));
    return {
      'name': key.name,
      'kind': key.kind,
      'algorithm': algorithmLabel(key.algorithm, key.bits),
      'fingerprint': fingerprint,
      'userIds': parsed.pgp?.userIdsMainFirst ?? const <String>[],
      'canBeSsh': parsed.hasSshForm && parsed.kind != crypto.KeyKind.ssh,
      'note': ?key.note,
      'expiresOn': ?key.expiresOn,
      if (warnings.isNotEmpty) 'warnings': cryptoWarningsView(warnings),
      if (held != null) 'held': {'id': held.id, 'name': held.name},
    };
  }

  /// Takes [source] out for good, once what takes its place is written. False when it couldn't be, or was changed in between: it
  /// then stays as it is.
  Future<bool> _removeOriginal(String kind, VaultEntry<Object?> source) async {
    var removed = true;
    try {
      await saveChanged((held) {
        final now = findEntry(held, kind, source.id);
        if (now == null) return held;
        removed = _sameEntry(now, source);
        return removed ? _listsWithout(held, now) : held;
      });
    } catch (_) {
      return false;
    }
    return removed;
  }

  /// Saves the item `ref` as a `to`, with what the form holds (`input`) over the draft: the new item is added, the links move to it,
  /// and the old one goes to the Trash, or is kept (a note with files), or, where there is no Trash, is deleted or kept as `old`
  /// says. One write, so it is all made or none of it; only a deletion takes a second one, so that no crash between two lists
  /// loses both, and when that one fails the original is kept and the answer says so (`originalKept`). Answers the new item's
  /// `ItemRef` and the id [undoConversion] takes.
  Future<Map<String, Object?>> saveConversion(Map<String, Object?> args) async {
    final session = requireSession();
    final source = _convertSource(args['ref']);
    final to = _convertKind(args['to']);
    // Changed since the draft was read, by a sync or another page: the form holds what the item no longer does
    if (args['seen'] != _seen(source)) throw const CoreFailure(CoreFailure.stale, 'the item changed: try again');
    final converted = await _converted(source, to, args, newUuid());
    final input = args['input'];
    if (input is! Map<String, Object?>) throw const CoreFailure(CoreFailure.invalid, 'there is nothing to save');
    final created = _filled(converted.entry, input);
    final OldItem old;
    if (converted.notices.contains(ConvertNotice.filesStay)) {
      old = OldItem.keep;
    } else if (source is BackupService || source is Contact) {
      old = switch (args['old']) {
        'delete' => OldItem.delete,
        'keep' => OldItem.keep,
        _ => throw const CoreFailure(CoreFailure.invalid, 'say what becomes of the original'),
      };
    } else {
      old = OldItem.trash;
    }
    final kind = itemKindOf(source);
    final createdKind = itemKindOf(created);
    // What asks for the vault password goes on asking. Set before the write, so the new item is never without it
    final reprompt = input['reprompt'] is bool ? input['reprompt']! as bool : itemHasReprompt(kind, source.id);
    if (reprompt && VaultService._repromptKinds.contains(createdKind)) await setItemReprompt(createdKind, created.id, true);
    // In the collection of the item it takes the place of
    await keepCollection?.call(source.spaceId, source.id, created.id);

    final touched = <VaultEntry<Object?>>[];
    await saveChanged((held) {
      final now = findEntry(liveListsOf(held), kind, source.id);
      if (now == null) throw const CoreFailure(CoreFailure.notFound, 'no such item');
      // Changed while the form was filled in: converting the copy read before would lose the change
      if (!_sameEntry(now, source)) throw const CoreFailure(CoreFailure.stale, 'the item changed: try again');
      final made = applyConversion(held, source: now, created: created, old: old, now: nowMs, account: accountOwner?.call());
      // A linked item this account may only read keeps the link it has
      final next = keepingEditable(held, made.lists).lists;
      final after = {for (final entry in entriesOf(next)) _placeOf(entry): entry};
      touched
        ..clear()
        ..addAll([
          for (final entry in entriesOf(held))
            if (after[_placeOf(entry)] case final other when other == null || !_sameEntry(other, entry)) entry,
        ]);
      // The lists are written one after another: a deleted original stays until the new item is written
      return old == OldItem.delete ? _listsAdding(next, now, at: made.undo.place) : next;
    });
    final written = {for (final entry in entriesOf(lists)) _placeOf(entry): entry};
    var originalKept = false;
    if (old == OldItem.delete) {
      originalKept = !await _removeOriginal(kind, source);
      if (originalKept) {
        // It stays as it is, so Undo has nothing of it to give back
        touched.removeWhere((was) => _placeOf(was) == _placeOf(source));
      } else {
        written.remove(_placeOf(source));
      }
    }
    // A vault that locked meanwhile keeps nothing of the change in memory
    if (identical(_session, session)) {
      _conversion = _Conversion(created, source.id, [for (final was in touched) (was: was, written: written[_placeOf(was)])]);
    }
    return {'ref': refOf(created), 'undo': created.id, if (originalKept) 'originalKept': true};
  }

  /// Takes back the change of type [id]: the new item goes, the old one comes back, and the links are as they were. An item changed
  /// since keeps its change.
  Future<void> undoConversion(String id) async {
    requireSession();
    final undo = _conversion;
    if (undo == null || undo.created.id != id) throw const CoreFailure(CoreFailure.notFound, 'there is nothing to undo');
    await saveChanged((held) {
      final current = {for (final entry in entriesOf(held)) _placeOf(entry): entry};
      final made = current[_placeOf(undo.created)];
      var next = made == null ? held : VaultLinks(this).withoutEntry(held, made);
      for (final (:was, :written) in undo.touched) {
        final now = current[_placeOf(was)];
        if (now == null) {
          if (written == null) next = _listsAdding(next, was);
        } else if (written != null && _sameEntry(now, written)) {
          next = listsWithEntry(next, was);
        }
      }
      return next;
    });
    _conversion = null;
    // An old item changed since it was moved there comes out of the Trash with its change
    if (VaultTrashing(this)._trashLists.entries.any((entry) => entry.id == undo.source)) await restoreFromTrash([undo.source]);
    final createdKind = itemKindOf(undo.created);
    if (itemHasReprompt(createdKind, id)) await setItemReprompt(createdKind, id, false);
  }

  /// [rows] of a form for the draft's fields [held]: a row that is a field of the draft as it is names it, so what that field holds
  /// besides, and a value longer than a form may add, are kept.
  List<Object?> _draftRows(List<CustomField> held, List<Object?> rows) {
    final claimed = <int>{};
    Object? placed(Object? row) {
      if (row is! Map<String, Object?>) return row;
      final next = {...row}..remove('origin');
      for (final (index, field) in held.indexed) {
        if (claimed.contains(index) || !field.isEditable || field.name != row['name'] || field.value != row['value']) continue;
        claimed.add(index);
        return {...next, 'origin': index};
      }
      return next;
    }

    return [for (final row in rows) placed(row)];
  }

  /// The draft with what the form holds written over it, held to what a save of its type is. A member the form doesn't have (tags,
  /// the space) stays as the draft has it.
  VaultEntry<Object?> _filled(VaultEntry<Object?> draft, Map<String, Object?> input) {
    final heldFields = VaultLinks(this)._fieldsOf(draft);
    final rows = input['fields'];
    final fields = rows is List<Object?> ? applyFields(heldFields, _draftRows(heldFields, rows)) : heldFields;
    Object? pinned(Object? held) => input['pinned'] is bool ? (input['pinned'] == true ? true : unset) : held;
    String? text(String key, {int max = _fieldLimit}) {
      final value = asString(input[key]).trim();
      if (value.length > max) throw CoreFailure(CoreFailure.invalid, '$key is too long');
      return value.isEmpty ? null : value;
    }

    // A note can hold the free text of the item this one takes the place of, which is longer than a detail: it is never cut
    String? noteText(String? held) => text('note', max: held != null && held.length > noteTextLimit ? held.length : noteTextLimit);

    // The note of a form that may not show one: left alone unless the form holds it
    Object? typedNote() => !input.containsKey('note') ? keep : (asString(input['note']).trim().isEmpty ? unset : asString(input['note']));

    switch (draft) {
      case final Login login:
        final name = text('name');
        final username = asString(input['username']).trim();
        final password = asString(input['password']);
        if (name == null || (username.isEmpty && password.isEmpty)) {
          throw const CoreFailure(CoreFailure.invalid, 'a login needs a name and a username or a password');
        }
        final typed = asStrings(input['websites']) ?? const <String>[];
        final ruleInput = input['websiteRules'] ?? rowsOfSites(typed, login.rules);
        final sites = websitesOf(readRules(ruleInput, login.rules, isSuffix: _readSuffixes()?.isListed));
        return login.copyWith(
          name: name,
          username: username.isEmpty ? unset : username,
          password: password.isEmpty ? unset : password,
          websites: sites.websites ?? unset,
          uris: sites.uris ?? unset,
          note: asString(input['note']).trim().isEmpty ? unset : asString(input['note']),
          pinned: pinned(keep),
          fields: fields,
        );
      case final SecureNote note:
        final title = text('title');
        final body = asString(input['text']);
        if (title == null) throw const CoreFailure(CoreFailure.invalid, 'a note needs a title');
        // What the old item holds may be longer than a note takes when typed: it is kept, never cut
        if (body.length > noteTextLimit && body.length > note.text.length) {
          throw const CoreFailure(CoreFailure.invalid, 'the note is too long');
        }
        return note.copyWith(title: title, text: body, pinned: pinned(keep), fields: fields);
      case final PaymentCard card:
        final values = VaultItems(this)._readCard({...input, 'note': null});
        return card.copyWith(
          name: values.name,
          cardholder: values.holder ?? unset,
          number: values.digits.isEmpty ? unset : values.digits,
          brand: values.brand ?? unset,
          expMonth: values.expMonth ?? unset,
          expYear: values.expYear ?? unset,
          code: values.code.isEmpty ? unset : values.code,
          pin: values.pin.isEmpty ? unset : values.pin,
          validFromMonth: values.fromMonth ?? unset,
          validFromYear: values.fromYear ?? unset,
          note: noteText(card.note) ?? unset,
          pinned: pinned(keep),
          fields: fields,
        );
      case final Identity identity:
        final name = text('name');
        if (name == null) throw const CoreFailure(CoreFailure.invalid, 'an identity needs a name');
        final documents = VaultItems(this)._documentsOf(input['documents'], identity.documents);
        final next = identity.copyWith(
          name: name,
          title: text('title') ?? unset,
          givenName: text('givenName') ?? unset,
          middleName: text('middleName') ?? unset,
          familyName: text('familyName') ?? unset,
          company: text('company') ?? unset,
          email: text('email') ?? unset,
          phone: text('phone') ?? unset,
          username: text('username') ?? unset,
          birthDate: VaultItems(this)._date(input['birthDate'], 'the birth date') ?? unset,
          address: VaultItems(this)._addressOf(input['address'], identity.address) ?? unset,
          documents: documents == null || documents.isEmpty ? unset : documents,
          note: noteText(identity.note) ?? unset,
          pinned: pinned(keep),
          fields: fields,
        );
        if (!next.isComplete) throw const CoreFailure(CoreFailure.invalid, 'an identity needs a detail besides its name');
        return next;
      case final OtpAccount code:
        // The form changes what the code is called, as the add form does, and nothing of its secret
        final name = text('name');
        if (name == null) throw const CoreFailure(CoreFailure.invalid, 'a code needs a name');
        if (_heldCode(code) != null) throw const CoreFailure(CoreFailure.duplicate, 'this code is saved already');
        return code.copyWith(name: name == _shownCode(code) ? keep : name, note: typedNote(), fields: fields);
      case final BackupService service:
        final name = text('name', max: 200);
        final codes = parseCodes(asString(input['text']));
        if (name == null || codes.isEmpty || codes.length > maxBackupCodes || codes.any((code) => code.length > maxBackupCodeLength)) {
          throw const CoreFailure(CoreFailure.invalid, 'a service needs a name and at least one code');
        }
        // A code the draft marked used stays used
        final held = {for (final code in service.codes) code.code: code};
        // The field is the service's name: an item's own title stays what it is called
        return service.copyWith(
          serviceName: name,
          codes: [for (final code in codes) held[code] ?? BackupCode(code: code)],
          note: typedNote(),
          fields: fields,
        );
      case final Contact contact:
        final name = text('name');
        if (name == null) throw const CoreFailure(CoreFailure.invalid, 'a contact needs a name');
        return contact.copyWith(
          name: name,
          company: text('company', max: contactDetailLimit) ?? unset,
          email: text('email', max: contactDetailLimit) ?? unset,
          phone: text('phone', max: contactDetailLimit) ?? unset,
          address: text('address', max: contactDetailLimit) ?? unset,
          note: asString(input['note']).trim().isEmpty ? unset : asString(input['note']),
          fields: fields,
        );
      case final VaultKey drafted:
        final name = text('name');
        if (name == null) throw const CoreFailure(CoreFailure.invalid, 'a key needs a name');
        if (_heldKey(drafted) case final held?) throw CoreFailure(CoreFailure.duplicate, held.name);
        final key = drafted.copyWith(name: name, note: typedNote(), fields: fields);
        if (input['asSsh'] != true) return key;
        final parsed = parsedKeyOf(key);
        if (!parsed.hasSshForm) throw const CoreFailure(CoreFailure.invalid, 'this key has no SSH form');
        return vaultKeyOf(parsed.withKind(crypto.KeyKind.ssh), id: key.id, name: name, origin: key.origin).copyWith(
          note: key.note,
          tags: key.tags,
          pinned: key.pinned,
          spaceId: key.spaceId,
          addedAt: key.addedAt,
          updatedAt: key.updatedAt,
          expiresOn: key.expiresOn,
          fields: fields,
          extra: key.extra,
        );
      default:
        throw const CoreFailure(CoreFailure.invalid, 'this kind of item has no form');
    }
  }
}

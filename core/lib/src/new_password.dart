// The rule for a password that is being set (never for one that opens something), as the setup screens show it
// (src/setup/strength.ts): the core's, so that the meter and what the server's account takes agree. Twelve characters or
// more, and a score from the bundled estimator that is not weak once the person's and the server's words are taken out.
import 'package:klavidor_core/features/sync/klavidor/km_password_rule.dart';

import 'vault_service.dart';

/// Whether [password] may be set. [userInputs] are what it must not be made of: the address, the name, the server.
bool strongEnough(VaultService vault, String password, {List<String> userInputs = const []}) =>
    kmNewPasswordAllowed(password, strength: _strength(vault), userInputs: userInputs);

/// The score a meter shows for a password being set, 0 to 4: the one [strongEnough] goes by.
int newPasswordScore(VaultService vault, String password, {List<String> userInputs = const []}) =>
    kmNewPasswordScore(password, strength: _strength(vault), userInputs: userInputs);

KmPasswordStrength _strength(VaultService vault) =>
    (password, userInputs) => vault.passwordStrength(password, userInputs)['score']! as int;

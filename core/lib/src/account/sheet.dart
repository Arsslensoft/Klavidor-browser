// The Emergency Sheet of a Secret Key as the pages draw it: the key as text, and the QR code a new device scans. It goes to the
// extension's own pages alone, never to a web page or to the server.
import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/features/sync/klavidor/km_secret_key_entry.dart';

import '../qr.dart';

Map<String, Object?> secretKeySheet(Uri server, String email, KmSecretKeyV2 key) {
  final sheet = KmEmergencySheetText(
    serverUrl: server.toString(),
    email: email.trim(),
    formattedSecretKey: key.format(),
    createdAt: DateTime.now(),
  );
  final code = qrModules(sheet.qrText);
  return {
    'server': sheet.serverUrl,
    'email': sheet.email,
    'secretKey': sheet.formattedSecretKey,
    'qr': {'size': code.size, 'modules': code.modules},
  };
}

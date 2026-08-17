# AutoFact Socio

Aplicación Flutter para socios y empresas de AutoFact. Permite consultar ventas
y compras, visualizar comprobantes y emitir facturas mediante el backend de
producción.

## Requisitos

- Flutter estable compatible con Dart 3.11 o superior.
- Android Studio para Android.
- macOS con Xcode y CocoaPods para iOS.

## Ejecutar

```bash
flutter pub get
flutter run
```

La aplicación usa por defecto:

```text
https://autofact.taxiadmin.cloud/api/v1
```

Para usar otra API:

```bash
flutter run --dart-define=API_URL=https://servidor.example/api/v1
```

## Preparar iOS en una Mac

```bash
git clone https://github.com/GabrielZambrano/autofactiracionapp.git
cd autofactiracionapp
flutter pub get
cd ios
pod install
cd ..
open ios/Runner.xcworkspace
```

En Xcode seleccione el equipo de Apple Developer en
`Runner > Signing & Capabilities`, conecte el iPhone y ejecute la aplicación.

El identificador inicial del paquete iOS es
`cloud.taxiadmin.autofactSocio`.

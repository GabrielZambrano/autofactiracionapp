import 'package:flutter/material.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart';
import 'api.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await initializeDateFormatting('es_EC');
  runApp(const SocioApp());
}

class SocioApp extends StatelessWidget {
  const SocioApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'AutoFact Móvil',
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(
        seedColor: const Color(0xff22b8cf),
        brightness: Brightness.dark,
      ),
      scaffoldBackgroundColor: const Color(0xff0b1729),
      cardTheme: const CardThemeData(color: Color(0xff172a46)),
      inputDecorationTheme: const InputDecorationTheme(
        border: OutlineInputBorder(),
      ),
      useMaterial3: true,
    ),
    home: const Gate(),
  );
}

class Gate extends StatefulWidget {
  const Gate({super.key});
  @override
  State<Gate> createState() => _GateState();
}

class _GateState extends State<Gate> {
  bool? session;
  @override
  void initState() {
    super.initState();
    Api.instance.hasSession().then((value) => setState(() => session = value));
  }

  @override
  Widget build(BuildContext context) {
    if (session == null)
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    return session!
        ? const Home()
        : Login(onLogin: () => setState(() => session = true));
  }
}

class Login extends StatefulWidget {
  const Login({super.key, required this.onLogin});
  final VoidCallback onLogin;
  @override
  State<Login> createState() => _LoginState();
}

class _LoginState extends State<Login> {
  final identifier = TextEditingController();
  final password = TextEditingController();
  bool loading = false;
  bool showPassword = false;
  String? error;
  Future<void> submit() async {
    final cleanIdentifier = identifier.text.replaceAll(RegExp(r'\D'), '');
    if (cleanIdentifier.length != 10 && cleanIdentifier.length != 13) {
      setState(
        () =>
            error = 'Ingrese una cédula de 10 dígitos o un RUC de 13 dígitos.',
      );
      return;
    }
    if (password.text.isEmpty) {
      setState(() => error = 'Ingrese la contraseña enviada a su correo.');
      return;
    }
    setState(() {
      loading = true;
      error = null;
    });
    try {
      await Api.instance.login(identifier.text, password.text);
      widget.onLogin();
    } catch (e) {
      setState(() => error = Api.instance.message(e));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 430),
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(28),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const CircleAvatar(
                      radius: 34,
                      child: Icon(Icons.receipt_long, size: 34),
                    ),
                    const SizedBox(height: 20),
                    Text(
                      'AutoFact Móvil',
                      style: Theme.of(context).textTheme.headlineMedium
                          ?.copyWith(fontWeight: FontWeight.bold),
                    ),
                    const Text('Acceso para socios y empresas.'),
                    const SizedBox(height: 28),
                    TextField(
                      controller: identifier,
                      keyboardType: TextInputType.number,
                      decoration: const InputDecoration(
                        labelText: 'RUC o cédula',
                        prefixIcon: Icon(Icons.badge_outlined),
                      ),
                    ),
                    const SizedBox(height: 14),
                    TextField(
                      controller: password,
                      obscureText: !showPassword,
                      decoration: const InputDecoration(labelText: 'Contraseña')
                          .copyWith(
                            suffixIcon: IconButton(
                              tooltip: showPassword
                                  ? 'Ocultar clave'
                                  : 'Ver clave',
                              onPressed: () =>
                                  setState(() => showPassword = !showPassword),
                              icon: Icon(
                                showPassword
                                    ? Icons.visibility_off_outlined
                                    : Icons.visibility_outlined,
                              ),
                            ),
                          ),
                    ),
                    if (error != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: Text(
                          error!,
                          style: const TextStyle(color: Colors.redAccent),
                        ),
                      ),
                    const SizedBox(height: 20),
                    FilledButton(
                      onPressed: loading ? null : submit,
                      child: Padding(
                        padding: const EdgeInsets.all(14),
                        child: Text(loading ? 'Ingresando...' : 'Ingresar'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

class Home extends StatefulWidget {
  const Home({super.key});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  int tab = 0;
  Map<String, dynamic>? me;
  String? error;
  @override
  void initState() {
    super.initState();
    Api.instance
        .me()
        .then((value) => setState(() => me = value))
        .catchError((e) => setState(() => error = Api.instance.message(e)));
  }

  @override
  Widget build(BuildContext context) {
    if (error != null) return Scaffold(body: Center(child: Text(error!)));
    if (me == null)
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    final company = me!['accountType'] == 'COMPANY';
    final pages = company
        ? [
            Dashboard(me: me!),
            CompanyIssue(me: me!),
            const Documents(sales: true, company: true),
            const Documents(sales: false, company: true),
            CompanyProfile(me: me!, logout: logout),
          ]
        : [
            Dashboard(me: me!),
            Issue(me: me!),
            const Documents(sales: true),
            const Documents(sales: false),
            Profile(me: me!, logout: logout),
          ];
    return Scaffold(
      appBar: AppBar(
        title: Text(
          ['Resumen', 'Emitir factura', 'Ventas', 'Compras', 'Mi cuenta'][tab],
        ),
      ),
      body: IndexedStack(index: tab, children: pages),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (value) => setState(() => tab = value),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.dashboard_outlined),
            label: 'Inicio',
          ),
          NavigationDestination(
            icon: Icon(Icons.add_circle_outline),
            label: 'Emitir',
          ),
          NavigationDestination(icon: Icon(Icons.north_east), label: 'Ventas'),
          NavigationDestination(icon: Icon(Icons.south_west), label: 'Compras'),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            label: 'Perfil',
          ),
        ],
      ),
    );
  }

  Future<void> logout() async {
    await Api.instance.logout();
    if (mounted)
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(builder: (_) => const Gate()),
        (_) => false,
      );
  }
}

String money(dynamic cents) => NumberFormat.currency(
  locale: 'es_EC',
  symbol: r'$',
).format(((cents ?? 0) as num) / 100);
String date(dynamic value) => value == null
    ? '-'
    : DateFormat(
        'dd/MM/yyyy',
      ).format(DateTime.parse(value.toString()).toLocal());
List<int> _availableYears() => List.generate(
  DateTime.now().year - 2019,
  (index) => DateTime.now().year - index,
);

class Dashboard extends StatefulWidget {
  const Dashboard({super.key, required this.me});
  final Map<String, dynamic> me;
  @override
  State<Dashboard> createState() => _DashboardState();
}

class _DashboardState extends State<Dashboard> {
  Map<String, dynamic>? data;
  int year = DateTime.now().year;
  int? month;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    data = null;
    if (mounted) setState(() {});
    data = await Api.instance.dashboard(
      year: year,
      month: month,
      company: widget.me['accountType'] == 'COMPANY',
    );
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    if (data == null) return const Center(child: CircularProgressIndicator());
    final company = widget.me['accountType'] == 'COMPANY';
    final sales = data!['sales'];
    final purchases = data!['purchases'];
    final entity = company ? widget.me['cooperative'] : widget.me['driver'];
    return RefreshIndicator(
      onRefresh: load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Hola, ${entity['legalName']}',
            style: Theme.of(
              context,
            ).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
          ),
          Text(
            company
                ? '${entity['ruc']} · Acceso empresarial'
                : '${entity['ruc']} · ${widget.me['cooperative']['legalName']}',
          ),
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Resumen $year · ${month == null ? 'Todo el año' : DateFormat.MMMM('es_EC').format(DateTime(year, month!))}',
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: DropdownButtonFormField<int>(
                          initialValue: year,
                          decoration: const InputDecoration(labelText: 'Año'),
                          items: _availableYears()
                              .map(
                                (value) => DropdownMenuItem(
                                  value: value,
                                  child: Text('$value'),
                                ),
                              )
                              .toList(),
                          onChanged: (value) {
                            if (value == null || value == year) return;
                            year = value;
                            load();
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: DropdownButtonFormField<int?>(
                          initialValue: month,
                          decoration: const InputDecoration(labelText: 'Mes'),
                          items: [
                            const DropdownMenuItem<int?>(
                              value: null,
                              child: Text('Todo el año'),
                            ),
                            ...List.generate(
                              12,
                              (index) => DropdownMenuItem<int?>(
                                value: index + 1,
                                child: Text(
                                  DateFormat.MMMM(
                                    'es_EC',
                                  ).format(DateTime(2024, index + 1)),
                                ),
                              ),
                            ),
                          ],
                          onChanged: (value) {
                            month = value;
                            load();
                          },
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 18),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            childAspectRatio: 1.45,
            children: [
              Metric(
                'Ventas',
                money(sales['_sum']['totalCents']),
                '${sales['_count']} facturas',
                Icons.trending_up,
              ),
              Metric(
                'Compras',
                money(purchases['_sum']['totalCents']),
                '${purchases['_count']} comprobantes',
                Icons.shopping_bag_outlined,
              ),
              Metric(
                'Balance',
                money(data!['balanceCents']),
                'Ventas menos compras',
                Icons.account_balance_wallet_outlined,
              ),
              Metric(
                company ? 'Socios' : 'Firma',
                company
                    ? '${data!['members'] ?? 0}'
                    : (widget.me['signature']['active']
                          ? 'Activa'
                          : 'Pendiente'),
                company
                    ? 'socios activos'
                    : (widget.me['signature']['active']
                          ? date(widget.me['signature']['expiresAt'])
                          : 'Contacte al administrador'),
                company ? Icons.groups_outlined : Icons.verified_user_outlined,
              ),
            ],
          ),
          const Card(
            child: ListTile(
              leading: Icon(Icons.security),
              title: Text('Firma protegida en el servidor'),
              subtitle: Text(
                'La aplicación nunca almacena su firma electrónica.',
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class Metric extends StatelessWidget {
  const Metric(this.title, this.value, this.note, this.icon, {super.key});
  final String title, value, note;
  final IconData icon;
  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: Theme.of(context).colorScheme.primary),
          const Spacer(),
          Text(title),
          Text(
            value,
            style: Theme.of(
              context,
            ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
          ),
          Text(
            note,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
      ),
    ),
  );
}

class Issue extends StatefulWidget {
  const Issue({super.key, required this.me});
  final Map<String, dynamic> me;
  @override
  State<Issue> createState() => _IssueState();
}

class _IssueState extends State<Issue> {
  final description = TextEditingController(text: 'Servicio de transporte');
  final amount = TextEditingController();
  List<dynamic> customers = [];
  List<dynamic> products = [];
  String? customerId;
  int vat = 0;
  bool sending = false;
  @override
  void initState() {
    super.initState();
    refreshCustomers();
    refreshProducts();
  }

  Future<void> refreshCustomers() async {
    customers = await Api.instance.customers();
    if (mounted) setState(() {});
  }

  Future<void> refreshProducts() async {
    products = await Api.instance.products();
    if (mounted) setState(() {});
  }

  Future<void> send() async {
    final value = double.tryParse(amount.text.replaceAll(',', '.'));
    if (value == null || value <= 0 || customerId == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Seleccione el cliente de la factura.')),
      );
      return;
    }
    setState(() => sending = true);
    final progressDialog = showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const PopScope(
        canPop: false,
        child: AlertDialog(
          content: Padding(
            padding: EdgeInsets.symmetric(vertical: 18),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 54,
                  height: 54,
                  child: CircularProgressIndicator(strokeWidth: 5),
                ),
                SizedBox(height: 22),
                Text(
                  'Generando factura',
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                ),
                SizedBox(height: 8),
                Text(
                  'Estamos enviando la información al SRI. No cierre la aplicación ni vuelva a presionar el botón.',
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),
      ),
    );
    String? resultMessage;
    var succeeded = false;
    try {
      await Api.instance.issue(
        driverId: widget.me['driver']['id'],
        description: description.text,
        subtotalCents: (value * 100).round(),
        vatBps: vat,
        buyerMode: 'CUSTOMER',
        customerId: customerId,
        production: widget.me['driver']['billingMode'] == 'PRODUCTION',
      );
      amount.clear();
      succeeded = true;
      resultMessage = 'Factura enviada correctamente al SRI';
    } catch (e) {
      resultMessage = Api.instance.message(e);
    } finally {
      if (mounted) {
        Navigator.of(context, rootNavigator: true).pop();
        await progressDialog;
        setState(() => sending = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(resultMessage ?? 'El proceso finalizó.'),
            backgroundColor: succeeded ? Colors.green.shade700 : null,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      Card(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Nueva factura',
                style: Theme.of(
                  context,
                ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
              ),
              Text(
                'Modo ${widget.me['driver']['billingMode'] == 'PRODUCTION' ? 'producción' : 'pruebas'}',
              ),
              const SizedBox(height: 18),
              const Text('Seleccione el cliente que recibirá la factura.'),
              const SizedBox(height: 14),
              Autocomplete<Map<String, dynamic>>(
                displayStringForOption: (item) =>
                    '${item['legalName']} · ${item['identification']}',
                optionsBuilder: (value) {
                  final query = value.text.toLowerCase().trim();
                  return customers.cast<Map<String, dynamic>>().where(
                    (item) =>
                        query.isEmpty ||
                        '${item['legalName']} ${item['identification']}'
                            .toLowerCase()
                            .contains(query),
                  );
                },
                onSelected: (item) => setState(() => customerId = item['id']),
                fieldViewBuilder: (context, controller, focus, submit) =>
                    TextField(
                      controller: controller,
                      focusNode: focus,
                      decoration: const InputDecoration(
                        labelText: 'Buscar cliente',
                        prefixIcon: Icon(Icons.search),
                      ),
                    ),
              ),
              const SizedBox(height: 14),
              Autocomplete<Map<String, dynamic>>(
                displayStringForOption: (item) =>
                    '${item['name']} · ${money(item['unitPriceCents'])}',
                optionsBuilder: (value) {
                  final query = value.text.toLowerCase().trim();
                  return products.cast<Map<String, dynamic>>().where(
                    (item) =>
                        query.isEmpty ||
                        '${item['name']} ${item['code']} ${item['description']}'
                            .toLowerCase()
                            .contains(query),
                  );
                },
                onSelected: (item) => setState(() {
                  description.text = item['description'];
                  amount.text = ((item['unitPriceCents'] as num) / 100)
                      .toStringAsFixed(2);
                  vat = item['vatBps'];
                }),
                fieldViewBuilder: (context, controller, focus, submit) =>
                    TextField(
                      controller: controller,
                      focusNode: focus,
                      decoration: const InputDecoration(
                        labelText: 'Buscar producto o servicio',
                        prefixIcon: Icon(Icons.inventory_2_outlined),
                      ),
                    ),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: description,
                decoration: const InputDecoration(labelText: 'Descripción'),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: amount,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: const InputDecoration(
                  labelText: 'Subtotal',
                  prefixText: r'$ ',
                ),
              ),
              const SizedBox(height: 14),
              DropdownButtonFormField<int>(
                initialValue: vat,
                decoration: const InputDecoration(labelText: 'IVA'),
                items: const [
                  DropdownMenuItem(value: 0, child: Text('0%')),
                  DropdownMenuItem(value: 1500, child: Text('15%')),
                ],
                onChanged: (value) => setState(() => vat = value ?? 0),
              ),
              const SizedBox(height: 20),
              FilledButton.icon(
                onPressed: sending || !widget.me['signature']['active']
                    ? null
                    : send,
                icon: const Icon(Icons.send),
                label: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Text(sending ? 'Procesando...' : 'Emitir factura'),
                ),
              ),
            ],
          ),
        ),
      ),
      const SizedBox(height: 12),
      OutlinedButton.icon(
        onPressed: () => showDialog(
          context: context,
          builder: (_) => CustomerDialog(onSaved: refreshCustomers),
        ),
        icon: const Icon(Icons.person_add_alt),
        label: const Text('Registrar cliente'),
      ),
      const SizedBox(height: 8),
      OutlinedButton.icon(
        onPressed: () => showDialog(
          context: context,
          builder: (_) => ProductDialog(onSaved: refreshProducts),
        ),
        icon: const Icon(Icons.add_box_outlined),
        label: const Text('Crear producto o servicio'),
      ),
    ],
  );
}

class CustomerDialog extends StatefulWidget {
  const CustomerDialog({super.key, required this.onSaved});
  final VoidCallback onSaved;
  @override
  State<CustomerDialog> createState() => _CustomerDialogState();
}

class _CustomerDialogState extends State<CustomerDialog> {
  final id = TextEditingController(),
      name = TextEditingController(),
      email = TextEditingController(),
      address = TextEditingController();
  bool looking = false, saving = false;
  String? lookupMessage;
  @override
  Widget build(BuildContext context) => Dialog.fullscreen(
    child: Scaffold(
      appBar: AppBar(
        leading: IconButton(
          onPressed: () => Navigator.pop(context),
          icon: const Icon(Icons.close),
        ),
        title: const Text('Registrar cliente'),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 20, 20, 120),
        children: [
          Icon(
            Icons.person_add_alt_1,
            size: 56,
            color: Theme.of(context).colorScheme.primary,
          ),
          const SizedBox(height: 12),
          Text(
            'Nuevo cliente',
            textAlign: TextAlign.center,
            style: Theme.of(
              context,
            ).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          const Text(
            'Consulte la identificación y complete los datos que falten antes de guardar.',
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 28),
          TextField(
            controller: id,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(
              labelText: 'RUC / Cédula',
              helperText: 'Detecta automáticamente persona o empresa',
            ),
          ),
          const SizedBox(height: 14),
          SizedBox(
            width: double.infinity,
            child: FilledButton.tonalIcon(
              onPressed: looking ? null : lookup,
              icon: const Icon(Icons.manage_search),
              label: Padding(
                padding: const EdgeInsets.symmetric(vertical: 14),
                child: Text(looking ? 'Consultando...' : 'Consultar datos'),
              ),
            ),
          ),
          if (lookupMessage != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                lookupMessage!,
                style: TextStyle(color: Theme.of(context).colorScheme.primary),
              ),
            ),
          const SizedBox(height: 18),
          TextField(
            controller: name,
            decoration: const InputDecoration(
              labelText: 'Razón social / Nombre',
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: email,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(labelText: 'Correo'),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: address,
            minLines: 2,
            maxLines: 4,
            decoration: const InputDecoration(labelText: 'Dirección'),
          ),
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Container(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
          decoration: BoxDecoration(
            color: Theme.of(context).scaffoldBackgroundColor,
            border: Border(
              top: BorderSide(color: Theme.of(context).dividerColor),
            ),
          ),
          child: Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: saving ? null : () => Navigator.pop(context),
                  child: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 15),
                    child: Text('Cancelar'),
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton(
                  onPressed: saving ? null : save,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 15),
                    child: Text(saving ? 'Guardando...' : 'Guardar cliente'),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
  Future<void> lookup() async {
    final identification = id.text.replaceAll(RegExp(r'\D'), '');
    if (identification.length != 10 && identification.length != 13) {
      setState(
        () => lookupMessage =
            'Ingrese una cédula de 10 dígitos o un RUC de 13 dígitos.',
      );
      return;
    }
    setState(() {
      looking = true;
      lookupMessage = null;
    });
    try {
      final data = await Api.instance.lookupTaxpayer(identification);
      name.text = data['legalName']?.toString() ?? '';
      email.text = data['email']?.toString() ?? '';
      address.text = data['address']?.toString() ?? '';
      setState(
        () => lookupMessage =
            'Datos encontrados. Puede completar o corregir correo y dirección.',
      );
    } catch (error) {
      setState(() => lookupMessage = Api.instance.message(error));
    } finally {
      if (mounted) setState(() => looking = false);
    }
  }

  Future<void> save() async {
    if (id.text.trim().isEmpty || name.text.trim().isEmpty) return;
    setState(() => saving = true);
    try {
      await Api.instance.createCustomer({
        'identification': id.text,
        'legalName': name.text,
        'email': email.text,
        'address': address.text,
      });
      widget.onSaved();
      if (mounted) Navigator.pop(context);
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(Api.instance.message(error))));
      }
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }
}

class ProductDialog extends StatefulWidget {
  const ProductDialog({super.key, required this.onSaved});
  final VoidCallback onSaved;
  @override
  State<ProductDialog> createState() => _ProductDialogState();
}

class _ProductDialogState extends State<ProductDialog> {
  final code = TextEditingController(),
      name = TextEditingController(),
      description = TextEditingController(),
      price = TextEditingController();
  int vat = 0;
  bool saving = false;
  @override
  Widget build(BuildContext context) => Dialog.fullscreen(
    child: Scaffold(
      appBar: AppBar(
        leading: IconButton(
          onPressed: () => Navigator.pop(context),
          icon: const Icon(Icons.close),
        ),
        title: const Text('Crear producto o servicio'),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 20, 20, 120),
        children: [
          Icon(
            Icons.inventory_2_outlined,
            size: 56,
            color: Theme.of(context).colorScheme.primary,
          ),
          const SizedBox(height: 12),
          Text(
            'Producto o servicio',
            textAlign: TextAlign.center,
            style: Theme.of(
              context,
            ).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 28),
          TextField(
            controller: code,
            decoration: const InputDecoration(labelText: 'Código'),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: name,
            decoration: const InputDecoration(labelText: 'Nombre'),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: description,
            minLines: 2,
            maxLines: 4,
            maxLength: 300,
            decoration: const InputDecoration(
              labelText: 'Descripción para la factura',
              helperText: 'Máximo 300 caracteres',
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: price,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(
              labelText: 'Precio sin IVA',
              prefixText: r'$ ',
            ),
          ),
          const SizedBox(height: 16),
          DropdownButtonFormField<int>(
            initialValue: vat,
            decoration: const InputDecoration(labelText: 'IVA'),
            items: const [
              DropdownMenuItem(value: 0, child: Text('0%')),
              DropdownMenuItem(value: 1500, child: Text('15%')),
            ],
            onChanged: (value) => setState(() => vat = value ?? 0),
          ),
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Container(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
          decoration: BoxDecoration(
            color: Theme.of(context).scaffoldBackgroundColor,
            border: Border(
              top: BorderSide(color: Theme.of(context).dividerColor),
            ),
          ),
          child: Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: saving ? null : () => Navigator.pop(context),
                  child: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 15),
                    child: Text('Cancelar'),
                  ),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton(
                  onPressed: saving ? null : save,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 15),
                    child: Text(saving ? 'Guardando...' : 'Guardar'),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
  Future<void> save() async {
    final amount = double.tryParse(price.text.replaceAll(',', '.'));
    if (amount == null || amount <= 0) return;
    setState(() => saving = true);
    try {
      await Api.instance.createProduct({
        'code': code.text,
        'name': name.text,
        'description': description.text,
        'unitPriceCents': (amount * 100).round(),
        'vatBps': vat,
      });
      widget.onSaved();
      if (mounted) Navigator.pop(context);
    } catch (error) {
      if (mounted)
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(Api.instance.message(error))));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }
}

class CompanyIssue extends StatefulWidget {
  const CompanyIssue({super.key, required this.me});
  final Map<String, dynamic> me;
  @override
  State<CompanyIssue> createState() => _CompanyIssueState();
}

class _CompanyIssueState extends State<CompanyIssue> {
  final description = TextEditingController(text: 'Servicio');
  final amount = TextEditingController();
  List<Map<String, dynamic>> buyers = [];
  String? buyerKey;
  int vatBps = 0;
  bool loading = true, sending = false;
  String? error, success;

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      final data = await Api.instance.companyBuyers();
      buyers = [
        ...List<dynamic>.from(
          data['members'] ?? [],
        ).map((item) => Map<String, dynamic>.from(item)),
        ...List<dynamic>.from(
          data['customers'] ?? [],
        ).map((item) => Map<String, dynamic>.from(item)),
      ];
    } catch (e) {
      error = Api.instance.message(e);
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> submit() async {
    final buyer = buyers.cast<Map<String, dynamic>?>().firstWhere(
      (item) => '${item?['buyerMode']}:${item?['id']}' == buyerKey,
      orElse: () => null,
    );
    final value = double.tryParse(amount.text.replaceAll(',', '.'));
    if (buyer == null ||
        value == null ||
        value <= 0 ||
        description.text.trim().length < 2) {
      setState(
        () => error =
            'Seleccione el cliente y complete correctamente la factura.',
      );
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Emitir factura real'),
        content: Text(
          'La empresa emitirá una factura en producción a ${buyer['legalName']} por ${NumberFormat.currency(locale: 'es_EC', symbol: r'$').format(value)}.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Confirmar emisión'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() {
      sending = true;
      error = null;
      success = null;
    });
    try {
      await Api.instance.issueCompany(
        buyerMode: buyer['buyerMode'],
        buyerId: buyer['id'],
        description: description.text.trim(),
        subtotalCents: (value * 100).round(),
        vatBps: vatBps,
      );
      amount.clear();
      setState(
        () => success =
            'Factura procesada. Revise el apartado Ventas para consultar su estado.',
      );
    } catch (e) {
      setState(() => error = Api.instance.message(e));
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (loading) return const Center(child: CircularProgressIndicator());
    final enabled = widget.me['capabilities']?['issueInvoices'] == true;
    return Stack(
      children: [
        ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(18),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      'Nueva factura de empresa',
                      style: Theme.of(context).textTheme.titleLarge?.copyWith(
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    const Text(
                      'Emisión manual en producción. Las programaciones solo las administra el contador.',
                    ),
                    const SizedBox(height: 18),
                    if (!enabled)
                      const Card(
                        child: ListTile(
                          leading: Icon(Icons.lock_outline),
                          title: Text('Emisión no disponible'),
                          subtitle: Text(
                            'La empresa necesita una firma electrónica vigente.',
                          ),
                        ),
                      ),
                    DropdownButtonFormField<String>(
                      initialValue: buyerKey,
                      decoration: const InputDecoration(
                        labelText: 'Socio o cliente',
                      ),
                      items: buyers
                          .map(
                            (item) => DropdownMenuItem(
                              value: '${item['buyerMode']}:${item['id']}',
                              child: Text(
                                item['legalName'],
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          )
                          .toList(),
                      onChanged: enabled
                          ? (value) => setState(() => buyerKey = value)
                          : null,
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: description,
                      enabled: enabled,
                      maxLength: 300,
                      decoration: const InputDecoration(
                        labelText: 'Descripción',
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: amount,
                      enabled: enabled,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                      decoration: const InputDecoration(
                        labelText: 'Subtotal',
                        prefixText: r'$ ',
                      ),
                    ),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<int>(
                      initialValue: vatBps,
                      decoration: const InputDecoration(labelText: 'IVA'),
                      items: const [
                        DropdownMenuItem(value: 0, child: Text('0%')),
                        DropdownMenuItem(value: 1500, child: Text('15%')),
                      ],
                      onChanged: enabled
                          ? (value) => setState(() => vatBps = value ?? 0)
                          : null,
                    ),
                    if (error != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: Text(
                          error!,
                          style: const TextStyle(color: Colors.redAccent),
                        ),
                      ),
                    if (success != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: Text(
                          success!,
                          style: const TextStyle(color: Colors.greenAccent),
                        ),
                      ),
                    const SizedBox(height: 18),
                    FilledButton.icon(
                      onPressed: enabled && !sending ? submit : null,
                      icon: const Icon(Icons.send),
                      label: const Padding(
                        padding: EdgeInsets.all(14),
                        child: Text('Emitir factura'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
        if (sending)
          Positioned.fill(
            child: ColoredBox(
              color: Colors.black54,
              child: const Center(
                child: Card(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        CircularProgressIndicator(),
                        SizedBox(height: 16),
                        Text('Enviando la factura al SRI…'),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class CompanyProfile extends StatefulWidget {
  const CompanyProfile({super.key, required this.me, required this.logout});
  final Map<String, dynamic> me;
  final VoidCallback logout;
  @override
  State<CompanyProfile> createState() => _CompanyProfileState();
}

class _CompanyProfileState extends State<CompanyProfile> {
  List<dynamic>? members;
  @override
  void initState() {
    super.initState();
    Api.instance.companyMembers().then((value) {
      if (mounted) setState(() => members = value);
    });
  }

  @override
  Widget build(BuildContext context) {
    final company = widget.me['cooperative'];
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Column(
            children: [
              ListTile(
                leading: const CircleAvatar(child: Icon(Icons.business)),
                title: Text(company['legalName']),
                subtitle: Text(company['ruc']),
              ),
              ListTile(
                leading: const Icon(Icons.email_outlined),
                title: const Text('Correo'),
                subtitle: Text(company['email'] ?? 'Sin correo'),
              ),
              ListTile(
                leading: const Icon(Icons.receipt_long),
                title: const Text('Punto de emisión'),
                subtitle: Text(
                  '${company['establishment']}-${company['emissionPoint']}',
                ),
              ),
              ListTile(
                leading: const Icon(Icons.verified_user),
                title: const Text('Firma electrónica'),
                subtitle: Text(
                  widget.me['signature']['active']
                      ? 'Vigente hasta ${date(widget.me['signature']['expiresAt'])}'
                      : 'No disponible',
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        Text(
          'Socios de la empresa',
          style: Theme.of(
            context,
          ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
        ),
        const SizedBox(height: 8),
        if (members == null)
          const Center(child: CircularProgressIndicator())
        else if (members!.isEmpty)
          const Card(child: ListTile(title: Text('No hay socios registrados')))
        else
          ...members!.map(
            (item) => Card(
              child: ListTile(
                leading: const Icon(Icons.person_outline),
                title: Text(item['legalName']),
                subtitle: Text('${item['ruc']} · ${item['status']}'),
              ),
            ),
          ),
        const SizedBox(height: 16),
        OutlinedButton.icon(
          onPressed: widget.logout,
          icon: const Icon(Icons.logout),
          label: const Text('Cerrar sesión'),
        ),
        const Padding(
          padding: EdgeInsets.all(20),
          child: Text(
            'La empresa puede consultar información y emitir facturas manuales. Las programaciones y configuraciones permanecen bajo control del contador.',
            textAlign: TextAlign.center,
          ),
        ),
      ],
    );
  }
}

class Documents extends StatefulWidget {
  const Documents({super.key, required this.sales, this.company = false});
  final bool sales;
  final bool company;
  @override
  State<Documents> createState() => _DocumentsState();
}

class _DocumentsState extends State<Documents> {
  List<dynamic>? items;
  String? error;
  int total = 0;
  int year = DateTime.now().year;
  int month = DateTime.now().month;
  DateTimeRange? range;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      items = null;
      error = null;
    });
    try {
      final data = widget.sales
          ? await Api.instance.invoices(
              year: year,
              month: range == null ? month : null,
              from: range?.start,
              to: range?.end,
              company: widget.company,
            )
          : await Api.instance.expenses(
              year: year,
              month: range == null ? month : null,
              from: range?.start,
              to: range?.end,
              company: widget.company,
            );
      if (mounted)
        setState(() {
          items = data['items'];
          total = data['total'] ?? 0;
          error = null;
        });
    } catch (e) {
      if (mounted) setState(() => error = Api.instance.message(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: load,
      child: ListView(
        padding: const EdgeInsets.all(12),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    range == null
                        ? '${widget.sales ? 'Ventas' : 'Compras'} · ${DateFormat.MMMM('es_EC').format(DateTime(year, month))} $year'
                        : '${widget.sales ? 'Ventas' : 'Compras'} · ${DateFormat('dd/MM/yyyy').format(range!.start)} — ${DateFormat('dd/MM/yyyy').format(range!.end)}',
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: DropdownButtonFormField<int>(
                          initialValue: year,
                          decoration: const InputDecoration(labelText: 'Año'),
                          items: _availableYears()
                              .map(
                                (value) => DropdownMenuItem(
                                  value: value,
                                  child: Text('$value'),
                                ),
                              )
                              .toList(),
                          onChanged: (value) {
                            if (value == null) return;
                            year = value;
                            range = null;
                            load();
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: DropdownButtonFormField<int>(
                          initialValue: month,
                          decoration: const InputDecoration(labelText: 'Mes'),
                          items: List.generate(
                            12,
                            (index) => DropdownMenuItem(
                              value: index + 1,
                              child: Text(
                                DateFormat.MMM(
                                  'es_EC',
                                ).format(DateTime(2024, index + 1)),
                              ),
                            ),
                          ),
                          onChanged: (value) {
                            if (value == null) return;
                            month = value;
                            range = null;
                            load();
                          },
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  SizedBox(
                    width: double.infinity,
                    child: OutlinedButton.icon(
                      onPressed: selectRange,
                      icon: const Icon(Icons.date_range),
                      label: Text(
                        range == null
                            ? 'Buscar por rango de fechas'
                            : 'Cambiar rango de fechas',
                      ),
                    ),
                  ),
                  if (range != null)
                    Align(
                      alignment: Alignment.centerRight,
                      child: TextButton.icon(
                        onPressed: () {
                          range = null;
                          load();
                        },
                        icon: const Icon(Icons.close),
                        label: const Text('Volver al mes completo'),
                      ),
                    ),
                  if (items != null)
                    Text(
                      total > items!.length
                          ? 'Mostrando ${items!.length} de $total documentos'
                          : '$total documentos',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 8),
          if (error != null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Center(child: Text(error!)),
            )
          else if (items == null)
            const Padding(
              padding: EdgeInsets.all(40),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (items!.isEmpty)
            const Padding(
              padding: EdgeInsets.all(40),
              child: Center(child: Text('No hay documentos en este período')),
            )
          else
            ...items!.map((item) {
              final id = item['id'].toString();
              final title = widget.sales
                  ? (item['buyerName'] ?? 'Cliente')
                  : (item['issuerName'] ?? 'Proveedor');
              final number = widget.sales
                  ? '${item['establishment']}-${item['emissionPoint']}-${item['sequence'].toString().padLeft(9, '0')}'
                  : '${item['documentNumber']}';
              return Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Card(
                  child: ListTile(
                    title: Text(title),
                    subtitle: Text(
                      '$number · ${date(widget.sales ? item['authorizedAt'] : item['issuedAt'])}',
                    ),
                    trailing: Text(
                      money(item['totalCents']),
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                    onTap: () =>
                        documentsSheet(context, item, title, number, id),
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }

  Future<void> selectRange() async {
    final first = DateTime(year, 1, 1);
    final last = DateTime(year, 12, 31);
    final selected = await showDateRangePicker(
      context: context,
      firstDate: first,
      lastDate: last,
      initialDateRange:
          range ??
          DateTimeRange(
            start: DateTime(year, month, 1),
            end: DateTime(year, month + 1, 0),
          ),
      helpText: 'Seleccione las fechas a consultar',
      saveText: 'Consultar',
    );
    if (selected == null) return;
    range = selected;
    year = selected.start.year;
    month = selected.start.month;
    await load();
  }

  void documentsSheet(
    BuildContext context,
    dynamic item,
    String title,
    String number,
    String id,
  ) => showModalBottomSheet(
    context: context,
    builder: (_) => SafeArea(
      child: Wrap(
        children: [
          ListTile(title: Text(title), subtitle: Text(number)),
          ListTile(
            leading: const Icon(Icons.receipt_long),
            title: const Text('Ver factura'),
            subtitle: const Text('Vista rápida sin descargar archivos'),
            onTap: () {
              Navigator.pop(context);
              showDialog(
                context: context,
                builder: (_) => DocumentReceipt(
                  sales: widget.sales,
                  company: widget.company,
                  id: id,
                  item: Map<String, dynamic>.from(item),
                  title: title,
                  number: number,
                ),
              );
            },
          ),
          ListTile(
            leading: const Icon(Icons.picture_as_pdf),
            title: const Text('Abrir PDF'),
            onTap: () {
              Navigator.pop(context);
              Api.instance.download(
                '/mobile/${widget.company ? 'company/' : ''}${widget.sales ? 'invoices' : 'expenses'}/$id/pdf',
                '${widget.sales ? 'venta' : 'compra'}-$id.pdf',
              );
            },
          ),
          ListTile(
            leading: const Icon(Icons.code),
            title: const Text('Abrir XML'),
            onTap: () {
              Navigator.pop(context);
              Api.instance.download(
                '/mobile/${widget.company ? 'company/' : ''}${widget.sales ? 'invoices' : 'expenses'}/$id/xml',
                '${widget.sales ? 'venta' : 'compra'}-$id.xml',
              );
            },
          ),
        ],
      ),
    ),
  );
}

class DocumentReceipt extends StatefulWidget {
  const DocumentReceipt({
    super.key,
    required this.sales,
    required this.company,
    required this.id,
    required this.item,
    required this.title,
    required this.number,
  });
  final bool sales;
  final bool company;
  final String id;
  final Map<String, dynamic> item;
  final String title, number;

  @override
  State<DocumentReceipt> createState() => _DocumentReceiptState();
}

class _DocumentReceiptState extends State<DocumentReceipt> {
  Map<String, dynamic>? detail;
  String? loadError;

  @override
  void initState() {
    super.initState();
    detail = widget.sales ? widget.item : null;
    if (!widget.sales) _loadDetail();
  }

  Future<void> _loadDetail() async {
    try {
      final result = await Api.instance.expenseDetail(
        widget.id,
        company: widget.company,
      );
      if (mounted) setState(() => detail = result);
    } catch (_) {
      if (mounted) {
        setState(() {
          detail = widget.item;
          loadError = 'No se pudo cargar el detalle completo del XML.';
        });
      }
    }
  }

  String detailMoney(dynamic value) {
    final amount = double.tryParse(
      value?.toString().replaceAll(',', '.') ?? '',
    );
    return amount == null
        ? (value?.toString() ?? '')
        : NumberFormat.currency(locale: 'es_EC', symbol: r'$').format(amount);
  }

  @override
  Widget build(BuildContext context) {
    final item = detail ?? widget.item;
    final details = List<dynamic>.from(item['details'] ?? const []);
    final identification = widget.sales
        ? (item['buyerRuc'] ?? 'No disponible')
        : (item['issuerRuc'] ?? 'No disponible');
    final issued = widget.sales ? item['authorizedAt'] : item['issuedAt'];
    return Dialog.fullscreen(
      child: Scaffold(
        appBar: AppBar(
          leading: IconButton(
            onPressed: () => Navigator.pop(context),
            icon: const Icon(Icons.close),
          ),
          title: const Text('Vista de factura'),
        ),
        body: detail == null
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  if (loadError != null)
                    Card(
                      color: Theme.of(context).colorScheme.errorContainer,
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Text(loadError!),
                      ),
                    ),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Icon(
                            Icons.receipt_long,
                            size: 54,
                            color: Theme.of(context).colorScheme.primary,
                          ),
                          const SizedBox(height: 12),
                          Text(
                            widget.sales
                                ? 'FACTURA EMITIDA'
                                : 'FACTURA RECIBIDA',
                            textAlign: TextAlign.center,
                            style: Theme.of(context).textTheme.labelLarge,
                          ),
                          Text(
                            widget.number,
                            textAlign: TextAlign.center,
                            style: Theme.of(context).textTheme.titleLarge
                                ?.copyWith(fontWeight: FontWeight.bold),
                          ),
                          const Divider(height: 34),
                          _ReceiptRow(
                            label: widget.sales ? 'Cliente' : 'Proveedor',
                            value: widget.title,
                          ),
                          _ReceiptRow(
                            label: 'Identificación',
                            value: '$identification',
                          ),
                          _ReceiptRow(label: 'Fecha', value: date(issued)),
                          if ((item['description'] ?? '').toString().isNotEmpty)
                            _ReceiptRow(
                              label: 'Descripción',
                              value: item['description'].toString(),
                            ),
                          if (details.isNotEmpty) ...[
                            const Divider(height: 30),
                            Text(
                              'Productos o servicios',
                              style: Theme.of(context).textTheme.titleMedium
                                  ?.copyWith(fontWeight: FontWeight.bold),
                            ),
                            const SizedBox(height: 8),
                            ...details.map((raw) {
                              final line = Map<String, dynamic>.from(
                                raw as Map,
                              );
                              return Container(
                                margin: const EdgeInsets.only(bottom: 10),
                                padding: const EdgeInsets.all(12),
                                decoration: BoxDecoration(
                                  border: Border.all(
                                    color: Theme.of(
                                      context,
                                    ).colorScheme.outlineVariant,
                                  ),
                                  borderRadius: BorderRadius.circular(12),
                                ),
                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    Text(
                                      (line['description'] ??
                                              'Producto o servicio')
                                          .toString(),
                                      style: const TextStyle(
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                    const SizedBox(height: 6),
                                    Text(
                                      'Cantidad: ${line['quantity'] ?? '1'}'
                                      '${(line['unitPrice'] ?? '').toString().isNotEmpty ? ' · P. unitario: ${detailMoney(line['unitPrice'])}' : ''}',
                                    ),
                                    if ((line['subtotal'] ?? '')
                                        .toString()
                                        .isNotEmpty)
                                      Text(
                                        'Subtotal: ${detailMoney(line['subtotal'])}',
                                        textAlign: TextAlign.right,
                                      ),
                                  ],
                                ),
                              );
                            }),
                          ],
                          const Divider(height: 30),
                          _ReceiptRow(
                            label: 'Subtotal',
                            value: money(item['subtotalCents']),
                          ),
                          _ReceiptRow(
                            label: 'IVA',
                            value: money(item['vatCents']),
                          ),
                          _ReceiptRow(
                            label: 'TOTAL',
                            value: money(item['totalCents']),
                            emphasized: true,
                          ),
                          if ((item['accessKey'] ?? '')
                              .toString()
                              .isNotEmpty) ...[
                            const Divider(height: 30),
                            const Text('Clave de acceso'),
                            const SizedBox(height: 5),
                            SelectableText(
                              item['accessKey'].toString(),
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}

class _ReceiptRow extends StatelessWidget {
  const _ReceiptRow({
    required this.label,
    required this.value,
    this.emphasized = false,
  });
  final String label, value;
  final bool emphasized;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 6),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(child: Text(label)),
        const SizedBox(width: 14),
        Expanded(
          flex: 2,
          child: Text(
            value,
            textAlign: TextAlign.right,
            style: emphasized
                ? Theme.of(
                    context,
                  ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold)
                : const TextStyle(fontWeight: FontWeight.w600),
          ),
        ),
      ],
    ),
  );
}

class Profile extends StatelessWidget {
  const Profile({super.key, required this.me, required this.logout});
  final Map<String, dynamic> me;
  final VoidCallback logout;
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      Card(
        child: Column(
          children: [
            ListTile(
              leading: const CircleAvatar(child: Icon(Icons.person)),
              title: Text(me['driver']['legalName']),
              subtitle: Text(me['driver']['ruc']),
            ),
            ListTile(
              leading: const Icon(Icons.business),
              title: Text(me['cooperative']['legalName']),
              subtitle: Text(me['cooperative']['ruc']),
            ),
            ListTile(
              leading: const Icon(Icons.receipt),
              title: const Text('Punto de emisión'),
              subtitle: Text(
                '${me['driver']['establishment']}-${me['driver']['emissionPoint']}',
              ),
            ),
            ListTile(
              leading: const Icon(Icons.verified_user),
              title: const Text('Firma electrónica'),
              subtitle: Text(
                me['signature']['active']
                    ? 'Vigente hasta ${date(me['signature']['expiresAt'])}'
                    : 'No disponible',
              ),
            ),
          ],
        ),
      ),
      const SizedBox(height: 16),
      OutlinedButton.icon(
        onPressed: logout,
        icon: const Icon(Icons.logout),
        label: const Text('Cerrar sesión'),
      ),
      const Padding(
        padding: EdgeInsets.all(20),
        child: Text(
          'La programación y administración tributaria se gestiona exclusivamente por el contador.',
          textAlign: TextAlign.center,
        ),
      ),
    ],
  );
}

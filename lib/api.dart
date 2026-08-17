import 'dart:io';
import 'package:dio/dio.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';

class Api {
  Api._();
  static final Api instance = Api._();
  static const baseUrl = String.fromEnvironment(
    'API_URL',
    defaultValue: 'https://autofact.taxiadmin.cloud/api/v1',
  );
  final storage = const FlutterSecureStorage();
  late final Dio dio =
      Dio(
          BaseOptions(
            baseUrl: baseUrl,
            connectTimeout: const Duration(seconds: 20),
            receiveTimeout: const Duration(seconds: 60),
          ),
        )
        ..interceptors.add(
          InterceptorsWrapper(
            onRequest: (options, handler) async {
              final token = await storage.read(key: 'token');
              if (token != null)
                options.headers['Authorization'] = 'Bearer $token';
              handler.next(options);
            },
          ),
        );

  Future<bool> hasSession() async => (await storage.read(key: 'token')) != null;
  Future<void> login(String identifier, String password) async {
    final response = await dio.post(
      '/auth/login',
      data: {
        'identifier': identifier.replaceAll(RegExp(r'\D'), ''),
        'password': password,
      },
    );
    if (!['MEMBER', 'OPERATOR'].contains(response.data['user']['role']))
      throw Exception('Esta cuenta no tiene acceso a la aplicación');
    await storage.write(key: 'token', value: response.data['token']);
  }

  Future<void> logout() async {
    try {
      await dio.post('/auth/logout');
    } finally {
      await storage.deleteAll();
    }
  }

  Future<Map<String, dynamic>> me() async =>
      Map<String, dynamic>.from((await dio.get('/mobile/me')).data);
  Future<Map<String, dynamic>> dashboard({
    int? year,
    int? month,
    bool company = false,
  }) async => Map<String, dynamic>.from(
    (await dio.get(
      company ? '/mobile/company/dashboard' : '/mobile/dashboard',
      queryParameters: {
        'year': year ?? DateTime.now().year,
        if (month != null) 'month': month,
      },
    )).data,
  );
  Future<Map<String, dynamic>> invoices({
    int? year,
    int? month,
    DateTime? from,
    DateTime? to,
    bool company = false,
  }) async => Map<String, dynamic>.from(
    (await dio.get(
      company ? '/mobile/company/invoices' : '/mobile/invoices',
      queryParameters: {
        'year': year ?? DateTime.now().year,
        if (month != null) 'month': month,
        if (from != null) 'from': _apiDate(from),
        if (to != null) 'to': _apiDate(to),
        'pageSize': 100,
      },
    )).data,
  );
  Future<Map<String, dynamic>> expenses({
    int? year,
    int? month,
    DateTime? from,
    DateTime? to,
    bool company = false,
  }) async => Map<String, dynamic>.from(
    (await dio.get(
      company ? '/mobile/company/expenses' : '/mobile/expenses',
      queryParameters: {
        'year': year ?? DateTime.now().year,
        if (month != null) 'month': month,
        if (from != null) 'from': _apiDate(from),
        if (to != null) 'to': _apiDate(to),
        'pageSize': 100,
      },
    )).data,
  );
  Future<Map<String, dynamic>> expenseDetail(
    String id, {
    bool company = false,
  }) async => Map<String, dynamic>.from(
    (await dio.get(
      company
          ? '/mobile/company/expenses/$id/detail'
          : '/mobile/expenses/$id/detail',
    )).data,
  );

  Future<List<dynamic>> companyMembers() async =>
      List<dynamic>.from((await dio.get('/mobile/company/members')).data);
  Future<Map<String, dynamic>> companyBuyers() async =>
      Map<String, dynamic>.from((await dio.get('/mobile/company/buyers')).data);
  Future<void> issueCompany({
    required String buyerMode,
    required String buyerId,
    required String description,
    required int subtotalCents,
    required int vatBps,
  }) async => dio.post(
    '/mobile/company/invoices',
    data: {
      'buyerMode': buyerMode,
      'buyerId': buyerId,
      'description': description,
      'subtotalCents': subtotalCents,
      'vatBps': vatBps,
    },
    options: Options(
      headers: {
        'Idempotency-Key':
            'company-mobile-${DateTime.now().microsecondsSinceEpoch}',
        'x-confirm-production': 'true',
      },
    ),
  );

  String _apiDate(DateTime value) =>
      '${value.year.toString().padLeft(4, '0')}-${value.month.toString().padLeft(2, '0')}-${value.day.toString().padLeft(2, '0')}';
  Future<List<dynamic>> customers() async =>
      List<dynamic>.from((await dio.get('/mobile/customers')).data);
  Future<Map<String, dynamic>> lookupTaxpayer(String identification) async =>
      Map<String, dynamic>.from(
        (await dio.post(
          '/mobile/taxpayers/lookup',
          data: {
            'identification': identification.replaceAll(RegExp(r'\D'), ''),
          },
        )).data,
      );
  Future<void> createCustomer(Map<String, dynamic> data) async =>
      dio.post('/mobile/customers', data: data);
  Future<List<dynamic>> products() async =>
      List<dynamic>.from((await dio.get('/mobile/products')).data);
  Future<void> createProduct(Map<String, dynamic> data) async =>
      dio.post('/mobile/products', data: data);
  Future<void> issue({
    required String driverId,
    required String description,
    required int subtotalCents,
    required int vatBps,
    required String buyerMode,
    String? customerId,
    required bool production,
  }) async {
    await dio.post(
      '/invoices/manual',
      data: {
        'driverId': driverId,
        'description': description,
        'subtotalCents': subtotalCents,
        'vatBps': vatBps,
        'buyerMode': buyerMode,
        if (customerId != null) 'customerId': customerId,
        'environment': production ? 'PRODUCTION' : 'TESTING',
      },
      options: Options(
        headers: {
          'Idempotency-Key': 'mobile-${DateTime.now().microsecondsSinceEpoch}',
          if (production) 'x-confirm-production': 'true',
        },
      ),
    );
  }

  Future<void> download(String path, String filename) async {
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/$filename');
    final response = await dio.get<List<int>>(
      path,
      options: Options(responseType: ResponseType.bytes),
    );
    await file.writeAsBytes(response.data!);
    await OpenFilex.open(file.path);
  }

  String message(Object error) {
    if (error is! DioException) {
      return error.toString().replaceFirst('Exception: ', '');
    }
    final data = error.response?.data;
    if (data is Map && data['message'] is String) {
      return data['message'] as String;
    }
    if (data is List && data.isNotEmpty && data.first is Map) {
      final issue = Map<String, dynamic>.from(data.first as Map);
      final path = issue['path'] is List
          ? (issue['path'] as List).join(', ')
          : '';
      if (path == 'description') {
        return 'La descripción no puede superar los 300 caracteres.';
      }
      if (issue['message'] is String) return issue['message'] as String;
    }
    return 'Revise los datos ingresados e intente nuevamente';
  }
}

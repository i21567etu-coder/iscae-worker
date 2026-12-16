# مراقب ISCAE التلقائي — دليل التشغيل

## ماذا يفعل؟
يفحص iscae.mr/resultats كل 20 ثانية على مدار الساعة. عند نشر Semestre أو Résultat Annuel جديد
(أو نسخة محدّثة بعد التظلمات) يرفعه إلى موقعك بنفس مسار الرفع الجماعي، ثم يرسل إليك بلاغاً بالإيميل.

## الملفات
- worker.js, Dockerfile, package.json  ← تُرفع إلى GitHub (في المستوى الأول، بدون مجلد)
- resultats.html                       ← يُرفع إلى موقعك (Vercel)
- .env.example                         ← قائمة المتغيرات (لا ترفعه إلى GitHub)

## Railway: المتغيرات (Variables)
SITE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, MAIL_TO, RESEND_API_KEY, SHARDS=1, CONCURRENCY=1,
LOOKBACK_DAYS=14  (راجع .env.example)

## إعدادات مهمة
- Settings ← Restart Policy ← Always
- حساب العامل (ADMIN_EMAIL) يجب أن يملك صلاحية رفع (مشرف رئيسي).
- LOW_MEMORY=1 يشغّل المتصفح بوضع الهاتف الموفّر للذاكرة (جودة صور أقل قليلاً). LOW_MEMORY=0 على خادم أقوى.
- يعيد العامل تحميل الصفحة كل 15 دقيقة (عند الخمول) ليلتقط أي تحديث لموقعك.

## التحقق
Deploy Logs يجب أن تُظهر:
  admin logged in; AutoSync running every 20s ...
  [p0] [AutoSync] page version 2026-12-15-letter+roles   ← تأكيد أن العامل يستعمل أحدث نسخة من الصفحة
  [mem] mem XXX/954 MB

## اختبار الرفع
1) احذف نتيجة سنوية واحدة من موقعك.
2) أضف مؤقتاً: LOOKBACK_DAYS=140 و AUTOSYNC_ONLY=ANNUEL ثم Deploy.
3) بعد الاختبار أعد LOOKBACK_DAYS=14 واحذف AUTOSYNC_ONLY.

## صلاحيات الموقع
- المشرف الرئيسي: كل شيء.
- مشرف الرفع: الرفع الجماعي + الرفع الفردي + Classement فقط.

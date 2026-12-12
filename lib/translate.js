'use strict';
/* Offline EN -> AR translator for item descriptions.
   Strategy: learned full-phrase overrides first, then longest-match
   dictionary over phrases and words. Part numbers, model codes, units and
   digits are passed through untouched. Output is a working draft the user
   can correct; corrections are learned back into the glossary. */

const DICT = {
  // --- supply / commercial -------------------------------------------
  'supply and installation': 'توريد وتركيب',
  'supply & installation': 'توريد وتركيب',
  'supply and install': 'توريد وتركيب',
  'supply only': 'توريد فقط',
  'installation and commissioning': 'التركيب والتشغيل',
  'testing and commissioning': 'الاختبار والتشغيل',
  'testing & commissioning': 'الاختبار والتشغيل',
  'annual maintenance contract': 'عقد صيانة سنوي',
  'preventive maintenance': 'صيانة وقائية',
  'maintenance': 'صيانة', 'installation': 'تركيب', 'commissioning': 'تشغيل',
  'configuration': 'إعداد وتهيئة', 'programming': 'برمجة', 'integration': 'تكامل',
  'training': 'تدريب', 'supervision': 'إشراف', 'consultation': 'استشارة',
  'site survey': 'معاينة الموقع', 'delivery': 'توصيل', 'transportation': 'نقل',
  'labour': 'أيدي عاملة', 'labor': 'أيدي عاملة', 'manpower': 'قوى عاملة',
  'warranty': 'ضمان', 'service': 'خدمة', 'services': 'خدمات', 'spare parts': 'قطع غيار',
  'supply': 'توريد', 'replacement': 'استبدال', 'repair': 'إصلاح', 'rental': 'إيجار',
  'subscription': 'اشتراك', 'license': 'ترخيص', 'licence': 'ترخيص', 'renewal': 'تجديد',
  'mobilization': 'التعبئة والتجهيز', 'handover': 'التسليم', 'inspection': 'فحص',
  // --- CCTV / security ------------------------------------------------
  'network camera': 'كاميرا شبكية', 'bullet camera': 'كاميرا بوليت',
  'dome camera': 'كاميرا دوم', 'ptz camera': 'كاميرا متحركة',
  'fixed bullet network camera': 'كاميرا شبكية ثابتة نوع بوليت',
  'ip camera': 'كاميرا آي بي', 'camera': 'كاميرا', 'cameras': 'كاميرات',
  'network video recorder': 'جهاز تسجيل فيديو شبكي',
  'digital video recorder': 'جهاز تسجيل فيديو رقمي',
  'surveillance hard drive': 'قرص صلب للمراقبة', 'hard drive': 'قرص صلب',
  'hard disk': 'قرص صلب', 'storage': 'تخزين', 'ir range': 'مدى الرؤية الليلية',
  'night vision': 'رؤية ليلية', 'motion detection': 'كشف الحركة',
  'access control': 'التحكم في الدخول', 'intercom': 'اتصال داخلي',
  'alarm system': 'نظام إنذار', 'fire alarm': 'إنذار حريق',
  'junction box': 'علبة توصيل', 'extension pole': 'عمود تمديد',
  'mounting bracket': 'حامل تثبيت', 'bracket': 'حامل', 'enclosure box': 'علبة حماية',
  'surveillance': 'مراقبة', 'security system': 'نظام أمني', 'monitoring': 'مراقبة',
  'video wall': 'جدار عرض', 'display': 'شاشة عرض', 'monitor': 'شاشة',
  // --- network / IT ---------------------------------------------------
  'network switch': 'سويتش شبكة', 'ethernet switch': 'سويتش إيثرنت',
  'managed switch': 'سويتش مُدار', 'unmanaged switch': 'سويتش غير مُدار',
  'patch panel': 'لوحة توصيل', 'patch cord': 'كيبل توصيل',
  'access point': 'نقطة وصول', 'wireless access point': 'نقطة وصول لاسلكية',
  'router': 'راوتر', 'firewall': 'جدار حماية', 'server': 'خادم',
  'workstation': 'محطة عمل', 'rack cabinet': 'خزانة شبكة', 'cabinet': 'خزانة',
  'rack': 'رف', 'power supply': 'مزود طاقة', 'adapter': 'محول',
  'network cable': 'كيبل شبكة', 'fiber optic cable': 'كيبل ألياف بصرية',
  'fiber optic': 'ألياف بصرية', 'cable': 'كيبل', 'cables': 'كابلات',
  'cabling': 'تمديد كابلات', 'conduit': 'مواسير كهربائية', 'trunking': 'قنوات تمديد',
  'connector': 'وصلة', 'uplink': 'وصلة صاعدة', 'software': 'برنامج',
  'client software': 'برنامج العميل', 'operating system': 'نظام تشغيل',
  'laptop': 'حاسب محمول', 'desktop computer': 'حاسب مكتبي', 'computer': 'حاسب آلي',
  'printer': 'طابعة', 'scanner': 'ماسح ضوئي', 'ups': 'مزود طاقة احتياطي',
  'battery': 'بطارية', 'memory': 'ذاكرة', 'processor': 'معالج',
  // --- electrical / general -------------------------------------------
  'electrical works': 'أعمال كهربائية', 'civil works': 'أعمال مدنية',
  'light fitting': 'وحدة إنارة', 'lighting': 'إنارة', 'cable tray': 'مسار كابلات',
  'circuit breaker': 'قاطع كهربائي', 'distribution board': 'لوحة توزيع',
  'socket': 'مقبس', 'switch': 'سويتش', 'earthing': 'تأريض', 'wiring': 'تمديدات',
  'generator': 'مولد', 'air conditioner': 'مكيف هواء', 'pump': 'مضخة',
  'valve': 'صمام', 'pipe': 'أنبوب', 'steel': 'حديد', 'aluminium': 'ألمنيوم',
  'stainless steel': 'ستانلس ستيل', 'plastic': 'بلاستيك', 'metal': 'معدن',
  'cctv system': 'نظام كاميرات المراقبة', 'cctv': 'كاميرات المراقبة',
  'bullet': 'بوليت', 'dome': 'دوم', 'base': 'قاعدة', 'pole': 'عمود',
  'pvc': 'بلاستيك PVC', 'utp': 'UTP', 'poe': 'PoE', 'of': '', 'the': '',
  'remote': 'عن بعد', 'live': 'مباشر', 'client': 'عميل', 'trunk port': 'منفذ ترنك',
  'deployment': 'تنفيذ', 'add-on': 'إضافي', 'station': 'محطة', 'video': 'فيديو',
  'displays': 'شاشات عرض', 'management': 'إدارة', 'linking': 'ربط', 'merging': 'دمج',
  'infrastructure': 'بنية تحتية', 'traffic': 'حركة البيانات', 'accessories': 'ملحقات',
  'accesseries': 'ملحقات', 'gigabit': 'جيجابت', 'port': 'منفذ', 'ports': 'منافذ',
  'bay': 'خانة', 'nic': 'كرت شبكة', 'mbps': 'ميجابت/ث', 'range': 'مدى',
  // --- enterprise IT, networking, servers, storage ---------------------
  'core switch': 'سويتش أساسي', 'access switch': 'سويتش وصول',
  'distribution switch': 'سويتش توزيع', 'business access': 'وصول الأعمال',
  'network attached storage': 'وحدة تخزين شبكية', 'enterprise storage': 'تخزين مؤسسي',
  'storage hard drive': 'قرص صلب للتخزين', 'solid state drive': 'قرص حالة صلبة',
  'power supply': 'مزود طاقة', 'redundant power supply': 'مزود طاقة احتياطي',
  'hot swappable': 'قابل للتبديل أثناء التشغيل', 'swappable': 'قابل للتبديل',
  'front-to-back': 'من الأمام إلى الخلف', 'back-to-front': 'من الخلف إلى الأمام',
  'online ups': 'مزود طاقة احتياطي مباشر', 'com interface': 'واجهة اتصال',
  'enterprise firewall gateway': 'بوابة جدار حماية مؤسسية',
  'firewall gateway': 'بوابة جدار حماية', 'dual sfp': 'منفذ SFP مزدوج',
  'rack mount': 'تثبيت على الرف', 'rack mounted': 'مثبت على الرف',
  'load balancer': 'موزع الأحمال', 'virtualization': 'الحوسبة الافتراضية',
  'hypervisor machine': 'جهاز الأنظمة الافتراضية', 'hypervisor': 'مشرف الأنظمة الافتراضية',
  'operating system': 'نظام تشغيل', 'next business day': 'يوم العمل التالي',
  'on-site support': 'دعم في الموقع', 'on site support': 'دعم في الموقع',
  'extended warranty': 'ضمان ممتد', 'technical support': 'دعم فني',
  'enterprise': 'مؤسسي', 'business': 'الأعمال', 'series': 'سلسلة',
  'gateway': 'بوابة', 'dual': 'مزدوج', 'redundant': 'احتياطي', 'dedicated': 'مخصص',
  'cache': 'ذاكرة مؤقتة', 'interface': 'واجهة', 'online': 'مباشر', 'offline': 'غير متصل',
  'managed': 'مُدار', 'unmanaged': 'غير مُدار', 'stackable': 'قابل للتكديس',
  'chassis': 'هيكل', 'module': 'وحدة', 'modular': 'وحدات', 'slot': 'فتحة',
  'transceiver': 'وحدة إرسال واستقبال', 'controller': 'وحدة تحكم',
  'bandwidth': 'عرض النطاق', 'throughput': 'معدل النقل', 'latency': 'زمن الاستجابة',
  'redundancy': 'تكرار احتياطي', 'failover': 'التحويل عند الفشل',
  'backup': 'نسخ احتياطي', 'recovery': 'استعادة', 'migration': 'ترحيل',
  'upgrade': 'ترقية', 'downgrade': 'تخفيض', 'expansion': 'توسعة',
  'capacity': 'سعة', 'speed': 'سرعة', 'voltage': 'جهد', 'current': 'تيار',
  'tower': 'برجي', 'blade': 'بليد', 'node': 'عقدة', 'cluster': 'مجموعة',
  'firmware': 'برنامج ثابت', 'driver': 'مشغل', 'dashboard': 'لوحة تحكم',
  'support': 'دعم', 'copper': 'نحاس', 'downlink': 'وصلة هابطة',
  'mounting': 'تثبيت', 'bundle': 'حزمة', 'spare': 'احتياطي',
  'desktop': 'مكتبي', 'portable': 'متنقل', 'rugged': 'متين',
  // --- services phrased "X Service" keep Arabic word order ---------------
  'programming service': 'خدمة برمجة', 'installation service': 'خدمة تركيب',
  'maintenance service': 'خدمة صيانة', 'support service': 'خدمة دعم',
  'configuration service': 'خدمة إعداد وتهيئة', 'consulting service': 'خدمة استشارية',
  'engineering service': 'خدمة هندسية', 'cloud service': 'خدمة سحابية',
  'annual subscription': 'اشتراك سنوي', 'one year': 'سنة واحدة', 'per year': 'سنوياً',
  // --- generic connectors ----------------------------------------------
  'with': 'مع', 'without': 'بدون', 'in each': 'في كل', 'to existing': 'للقائم',
  'existing live': 'القائم والعامل', 'and': 'و', 'or': 'أو',
  // --- qualifiers / units ---------------------------------------------
  'indoor': 'داخلي', 'outdoor': 'خارجي', 'waterproof': 'مقاوم للماء',
  'wall mount': 'تثبيت على الحائط', 'ceiling mount': 'تثبيت على السقف',
  'pole mount': 'تثبيت على عمود', 'portable': 'متنقل', 'wireless': 'لاسلكي',
  'wired': 'سلكي', 'rechargeable': 'قابل للشحن', 'heavy duty': 'شاق التحمل',
  'high resolution': 'دقة عالية', 'resolution': 'دقة', 'long range': 'مدى بعيد',
  'original': 'أصلي', 'genuine': 'أصلي', 'new': 'جديد', 'used': 'مستعمل',
  'complete set': 'طقم كامل', 'set': 'طقم', 'kit': 'عدة', 'per unit': 'للوحدة',
  'including': 'شامل', 'includes': 'يشمل', 'excluding': 'باستثناء',
  'as per': 'حسب', 'as required': 'حسب الحاجة', 'approximately': 'تقريباً',
  'up to': 'حتى', 'with': 'مع', 'and': 'و', 'for': 'لـ', 'per': 'لكل',
  'point': 'نقطة', 'points': 'نقاط', 'each': 'لكل', 'roll': 'لفة', 'box': 'علبة',
  'piece': 'قطعة', 'pieces': 'قطع', 'meter': 'متر', 'meters': 'متر',
  'square meter': 'متر مربع', 'hour': 'ساعة', 'hours': 'ساعة', 'day': 'يوم',
  'days': 'أيام', 'month': 'شهر', 'months': 'أشهر', 'year': 'سنة', 'years': 'سنوات',
  'lot': 'إجمالي', 'lump sum': 'مبلغ مقطوع', 'unit': 'وحدة', 'units': 'وحدات',
  'existing': 'القائم', 'required': 'مطلوب', 'optional': 'اختياري',
  'system': 'نظام', 'project': 'مشروع', 'site': 'موقع', 'building': 'مبنى',
  'floor': 'طابق', 'room': 'غرفة', 'office': 'مكتب', 'villa': 'فيلا',
  'warehouse': 'مستودع', 'factory': 'مصنع', 'branch': 'فرع', 'main': 'رئيسي',
  'additional': 'إضافي', 'extra': 'إضافي', 'standard': 'قياسي', 'model': 'موديل',
  'type': 'نوع', 'size': 'مقاس', 'color': 'لون', 'colour': 'لون',
  'brand': 'ماركة', 'quantity': 'كمية', 'quality': 'جودة', 'price': 'سعر',
  'discount': 'خصم', 'total': 'الإجمالي', 'free': 'مجاني',
};

const PHRASES = Object.keys(DICT).filter(k => k.includes(' '))
  .sort((a, b) => b.length - a.length);

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// a token that is a code/model/measurement is left exactly as written
const isCode = (w) => /\d/.test(w) || /^[A-Z0-9][A-Z0-9\-\/_.]{1,}$/.test(w);

function translate(text, learned) {
  const src = String(text || '').trim();
  if (!src) return '';
  const lookup = learned || {};

  // 1. exact learned phrase for the whole description
  const whole = lookup[norm(src)];
  if (whole) return whole;

  // translate each sentence/segment, keeping separators
  return src.split(/(\s*[.,;·|\n]\s*)/).map(seg => {
    if (/^\s*[.,;·|\n]\s*$/.test(seg) || !seg.trim()) return seg;
    return translateSegment(seg, lookup);
  }).join('');
}

function translateSegment(seg, lookup) {
  const exact = lookup[norm(seg)] || DICT[norm(seg)];
  if (exact) return exact;

  let work = ' ' + seg.replace(/\s+/g, ' ').trim() + ' ';
  const slots = [];
  const stash = (ar) => { slots.push(ar); return ` \u0000${slots.length - 1}\u0000 `; };

  // 2. longest multi-word phrases first (learned phrases outrank the dictionary)
  const learnedPhrases = Object.keys(lookup).filter(k => k.includes(' '))
    .sort((a, b) => b.length - a.length);
  for (const p of learnedPhrases.concat(PHRASES)) {
    const re = new RegExp('(?<=[^A-Za-z0-9])' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[^A-Za-z0-9])', 'gi');
    work = work.replace(re, () => stash(lookup[p] || DICT[p]));
  }

  // 3. single words
  const out = work.trim().split(' ').map(w => {
    if (!w) return w;
    if (/^\u0000\d+\u0000$/.test(w)) return w;
    const bare = w.replace(/^[^\w؀-ۿ]+|[^\w؀-ۿ]+$/g, '');
    if (!bare) return w;
    if (isCode(bare)) return w;                       // part numbers, 8MP, 4K, 300/200MM
    const look = (x) => {
      const k = norm(x);
      if (k in lookup) return lookup[k];
      if (k in DICT) return DICT[k];
      if (k.endsWith('s')) {
        const sg = k.slice(0, -1);
        if (sg in lookup) return lookup[sg];
        if (sg in DICT) return DICT[sg];
      }
      return null;
    };
    const hit = look(bare);
    if (hit !== null) return hit === '' ? '' : w.replace(bare, hit);
    // Metal/PVC, Cat-6/Cat-6a: translate each side of a slash on its own
    if (bare.includes('/') && !isCode(bare)) {
      const parts = bare.split('/');
      if (parts.some(p => look(p) !== null)) {
        return w.replace(bare, parts.map(p => { const h = look(p); return h === null || h === '' ? p : h; }).join('/'));
      }
    }
    return w;                                         // unknown English is left as-is
  }).filter(w => w !== '').join(' ');

  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]).replace(/\s+/g, ' ').trim();
}

/* how much of the text was actually converted — lets the UI flag weak output */
function coverage(src, out) {
  const words = String(src).split(/\s+/).filter(w => /[A-Za-z]{2,}/.test(w) && !isCode(w));
  if (!words.length) return 1;
  const left = String(out).split(/\s+/).filter(w => /[A-Za-z]{2,}/.test(w) && !isCode(w));
  return Math.max(0, 1 - left.length / words.length);
}

module.exports = { translate, coverage, DICT };

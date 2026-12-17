# Değişiklik günlüğü

Her sürümün kısa, kullanıcıya dönük açıklaması. Varsayılan dala uygulamayı etkileyen bir değişiklik
gönderildiğinde CI otomatik olarak yeni bir sürüm yayınlar; sürümün açıklaması buradaki ilgili
bölümden ve o sürümdeki commit'lerden oluşturulur.

## 1.0.3

**Kurulum betiği**
- Son sürüm artık GitHub API'si yerine doğrudan sürüm sayfasının yönlendirmesiyle bulunuyor. API, aynı ağdan saatte 60 isteği aşınca reddediyordu ve kurulum "İndirme bağlantısı bulunamadı" diyerek duruyordu; API yalnızca yedek olarak kaldı.
- 1.0.2 notlarındaki bir yanlış düzeltildi: önceki betik açık uygulamayı algılıyordu; sorun, uygulamaya kapanmak için yalnızca 1 saniye tanıması ve macOS'un otomasyon izni penceresine takılabilmesiydi.

## 1.0.2

**Kurulum betiği ile güncelleme**
- Tek satırlık kurulum komutu açık olan uygulamayı ⌘Q ile çıkar gibi kapatıyor, kapanmasını bekliyor ve ancak ondan sonra eski sürümün yerine yenisini koyuyor. Önceki betik yalnızca 1 saniye bekliyordu; uygulama o sürede kapanmazsa eski sürüm açık kalıyordu.
- Uygulama kapanmazsa (örneğin çalışan bir ajan için onay bekliyorsa) betik hiçbir şeyi değiştirmeden duruyor ve ne yapılacağını söylüyor.
- Kapatmak için macOS izin penceresi çıkmıyor; uygulama (1.0.1 ve sonrası) kapanırken kullandığı modeli bellekten çıkarıyor.
- Yeni sürüm `/Applications` yerine `~/Applications` içine kurulmak zorunda kalırsa eski kopya için uyarı veriliyor.
- Eski bir sürüm açıkken komutu çalıştırıp güncellemeyi sınayan bir Mac testi eklendi.

## 1.0.1

**Bellek (RAM) yönetimi**
- Model artık yalnızca kullanılırken bellekte: son yanıttan **10 dakika** sonra Ollama modeli RAM'den çıkarır (önceden 30 dakikaydı). Süre Ayarlar → Ajan'dan seçilebilir: hemen, 5 dk, 10 dk, 30 dk, 1 saat ya da uygulama kapanana kadar.
- **Uygulama kapanınca** bu uygulamanın kullandığı modeller bellekten hemen silinir (başka programların yüklediği modellere dokunulmaz). Ayarlardan kapatılabilir.
- Pencereyi kapatmak artık uygulamadan çıkar; bir ajan çalışıyorsa önce onay sorulur.
- Kenar çubuğunda **"Bellekte:"** satırı: hangi modelin RAM'de olduğu, ne kadar yer kapladığı ve ne zaman boşalacağı görünür; tek tıkla hemen boşaltılabilir.

**Küçük modellerle daha dayanıklı çalışma**
- Model kullanamayacağı bir aracı çağırdığında yanıt sessizce boş kalıyordu; artık modele kullanabileceği araçlar hatırlatılıyor.
- Ultra modunda planlayıcı plan göndermeden susarsa ya da adım sınırını keşifle tüketirse istek tek bir kodlayıcı görevi olarak yürütülüyor.
- Hiç çıktı üretmeyen bir turda ne denenebileceğini söyleyen bir not gösteriliyor.
- Dosya aramada `/` ile başlayan veya mutlak desenler kabul ediliyor, yanlış alana yazılan desen düzeltiliyor, olmayan klasör için açık hata veriliyor.

## 1.0.0

İlk sürüm: Ollama / LM Studio (MLX) ile yerel çalışan, Ajan ve Ultra (planlayıcı + paralel alt ajanlar + inceleyici) modlu Mac kodlama asistanı.

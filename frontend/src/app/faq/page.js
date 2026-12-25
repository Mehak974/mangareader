import { buildMetadata, faqSchema, getServerSiteIdentity } from "@/lib/seo";
import JsonLd from "@/components/JsonLd";
import LegalNav from "@/components/LegalNav";

export async function generateMetadata() {
  const { domain, siteName } = await getServerSiteIdentity();
  return buildMetadata({
    title: "FAQ — Frequently Asked Questions",
    description: `Answers to common questions about reading manga, manhwa, and manhua on ${siteName}.`,
    path: "/faq",
    domain,
  });
}

function getFaqs(domain, siteName) {
  return [
    { question: `Why is ${domain} free?`, answer: `Because I built this platform out of frustration. I was tired of sites that either charged money or flooded every single page with terrible, intrusive pop-up ads. Reading is completely free here, and the servers are supported entirely by clean, unobtrusive banner ads and reader donations.` },
    { question: "Do I need an account to read?", answer: "Not at all! However, I highly recommend creating one. One of the reasons I built this site was because I kept forgetting what chapter I was on. A free account automatically tracks your reading history and lets you bookmark your favorite series." },
    { question: "Why is a chapter missing or broken?", answer: `${siteName} acts as an aggregator. Sometimes the original source we fetch from goes down or removes a chapter. If you see this, try switching the source on the manga page. If it's completely broken, let me know via the Contact page and I'll look into it!` },
    { question: "Are there going to be annoying pop-up ads?", answer: "No. Never. I am a manga reader myself and I hate those fake 'Download Now' buttons and redirects. We only use standard banner ads to keep the servers alive. If you ever see a pop-up, it's a rogue advertiser—please report it so I can block them." },
    { question: "How do I change reading direction?", answer: "Go to Settings → Reader → Reading Direction. You can swap between Right-to-left (manga), Left-to-right (manhwa/manhua), and Vertical scroll (webtoons)." },
    { question: "How can I support the site?", answer: `The best way to support us is by sharing ${siteName} with your friends, bookmarking the site, and reporting any broken chapters so we can keep the library in top shape!` },
  ];
}

export default async function FaqPage() {
  const { domain, siteName } = await getServerSiteIdentity();
  const FAQS = getFaqs(domain, siteName);
  return (
    <div className="legal-page">
      <JsonLd data={faqSchema(FAQS)} />
      <div className="legal-container">
        <LegalNav />
        <h1>Frequently Asked Questions</h1>
        <div className="faq-list">
          {FAQS.map((faq, i) => (
            <details key={i} className="faq-item">
              <summary className="faq-question">{faq.question}</summary>
              <p className="faq-answer">{faq.answer}</p>
            </details>
          ))}
        </div>
        <div className="faq-footer">
          <p>Still have questions? <a href="/contact">Contact us</a>.</p>
        </div>
      </div>
    </div>
  );
}

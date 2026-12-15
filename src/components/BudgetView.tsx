import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Camera, Plus, Trash2, Users, User, ArrowRightLeft, Loader2, CheckCircle2, List, Wallet, PieChart, X, ChevronUp, ChevronDown, Download, Key } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { collection, addDoc, deleteDoc, updateDoc, onSnapshot, query, doc } from 'firebase/firestore';
import { db, auth } from '../lib/firebase';
import { JPY_TWD, KRW_TWD } from '../constants';
import { Expense, SplitExpense, CurrencyType } from '../types';
import { scanReceipt, getStoredGeminiApiKey, setStoredGeminiApiKey } from '../services/gemini';
import { cn } from '../lib/utils';
import { useTrip } from '../context/TripContext';

function getLocalDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeDateInput(dateStr?: string): string {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    return dateStr.trim();
  }
  return getLocalDateString();
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errInfo = {
    error: errorMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
    operationType,
    path
  }
  console.error('Firestore Error Detailed:', JSON.stringify(errInfo));
  
  if (errorMessage.includes('Failed to fetch') || errorMessage.includes('backend')) {
    console.warn("⚠️ 資料庫連線失敗。如果您使用的是 GitHub Pages，請檢查 Firebase 設定中的 'Authorized Domains'。");
    return;
  }
  
  if (operationType === OperationType.LIST || operationType === OperationType.GET) {
    if (errorMessage.includes('permission')) {
      alert("讀取失敗：權限不足。請檢查 Firebase 安全規則。");
    }
  } else if (operationType === OperationType.CREATE || operationType === OperationType.DELETE || operationType === OperationType.WRITE) {
    alert("操作失敗，可能是網路連線不穩或權限不足。");
  }
}

export const BudgetView: React.FC = () => {
  const { currentTrip } = useTrip();
  const MEMBERS = currentTrip.members;
  const MEMBER_COLORS = currentTrip.memberColors;
  const CATEGORIES = currentTrip.categories;
  const targetCurrencies: CurrencyType[] = useMemo(() => [currentTrip.currency, 'TWD'], [currentTrip.currency]);

  const [tab, setTab] = useState<'personal' | 'split'>(() => {
    const saved = localStorage.getItem('budget_last_tab');
    return saved === 'split' ? 'split' : 'personal';
  });
  const [currency, setCurrency] = useState<CurrencyType>(currentTrip.currency);
  
  // Expenses State from Firestore
  const [expenses, setExpenses] = useState<Expense[]>([]);
  
  // Split State from Firestore
  const [splitExpenses, setSplitExpenses] = useState<SplitExpense[]>([]);
  const [isCloudConnected, setIsCloudConnected] = useState(false);

  // Personal Form State
  const [formData, setFormData] = useState({
    name: '',
    amount: '',
    preTaxAmount: '',
    date: getLocalDateString(),
    currency: currentTrip.currency as CurrencyType,
    category: CATEGORIES[0],
    store: '',
    items: [] as { name: string; translatedName?: string; price: number }[]
  });

  // Controlled Split Form State
  const [splitForm, setSplitForm] = useState({
    name: '',
    amount: '',
    currency: currentTrip.currency as CurrencyType,
    payer: MEMBERS[0] || '',
    date: getLocalDateString(),
  });

  const [currentMember, setCurrentMember] = useState(() => {
    const parsed = parseInt(localStorage.getItem('budget_last_member') || '0', 10);
    if (isNaN(parsed) || parsed < 0 || parsed >= MEMBERS.length) return 0;
    return parsed;
  });

  const [splitChecked, setSplitChecked] = useState<boolean[]>(() => MEMBERS.map(() => true));

  // Sync currency, member bounds, and form defaults when trip switches
  useEffect(() => {
    setCurrency(currentTrip.currency);
    setCurrentMember(prev => (prev < 0 || prev >= currentTrip.members.length ? 0 : prev));
    setSplitChecked(currentTrip.members.map(() => true));
    setFormData(prev => ({
      ...prev,
      currency: currentTrip.currency,
      category: currentTrip.categories[0]
    }));
    setSplitForm(prev => ({
      ...prev,
      currency: currentTrip.currency,
      payer: currentTrip.members[0] || ''
    }));
  }, [currentTrip.id, currentTrip.currency, currentTrip.categories, currentTrip.members]);

  useEffect(() => {
    localStorage.setItem('budget_last_tab', tab);
  }, [tab]);

  useEffect(() => {
    localStorage.setItem('budget_last_member', currentMember.toString());
  }, [currentMember]);

  const [showAnalytics, setShowAnalytics] = useState(false);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeyNotice, setApiKeyNotice] = useState('');
  const [hasLocalKey, setHasLocalKey] = useState(() => Boolean(getStoredGeminiApiKey()));
  
  const [isScanning, setIsScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [scanSuccessInfo, setScanSuccessInfo] = useState<{ store: string; amount: number; itemCount: number } | null>(null);
  const [showItemsFor, setShowItemsFor] = useState<string | number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const splitFileInputRef = useRef<HTMLInputElement>(null);
  const scanResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (scanResetTimerRef.current) clearTimeout(scanResetTimerRef.current);
    };
  }, []);

  const safeMemberIndex = currentMember >= 0 && currentMember < MEMBERS.length ? currentMember : 0;
  const currentMemberName = MEMBERS[safeMemberIndex] || '';

  // Firestore Sync
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  
  useEffect(() => {
    const qExpenses = query(collection(db, 'expenses'));
    const unsubExpenses = onSnapshot(qExpenses, (snapshot) => {
      const data = snapshot.docs.map(document => ({ 
        ...document.data(), 
        id: document.id 
      })) as any[];
      setExpenses(data);
      setIsCloudConnected(true);
    }, (error) => {
      setIsCloudConnected(false);
      handleFirestoreError(error, OperationType.GET, 'expenses');
    });

    const qSplit = query(collection(db, 'splitExpenses'));
    const unsubSplit = onSnapshot(qSplit, (snapshot) => {
      const data = snapshot.docs.map(document => ({ 
        ...document.data(), 
        id: document.id 
      })) as any[];
      setSplitExpenses(data);
      setIsCloudConnected(true);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'splitExpenses');
    });

    return () => {
      unsubExpenses();
      unsubSplit();
    };
  }, []);

  const compressImageForOcr = (file: File): Promise<{ base64: string; mimeType: string }> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let { width, height } = img;
          const MAX_DIM = 1000; // Ultra-fast OCR resolution (~80KB payload)
          if (width > MAX_DIM || height > MAX_DIM) {
            if (width > height) {
              height = Math.round((height * MAX_DIM) / width);
              width = MAX_DIM;
            } else {
              width = Math.round((width * MAX_DIM) / height);
              height = MAX_DIM;
            }
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            return resolve({ base64: (e.target?.result as string).split(',')[1], mimeType: file.type || 'image/jpeg' });
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.70);
          resolve({
            base64: dataUrl.split(',')[1],
            mimeType: 'image/jpeg',
          });
        };
        img.onerror = () => reject(new Error('圖片載入失敗，請換一張清晰圖片'));
        img.src = e.target?.result as string;
      };
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  };

  const handleScan = async (e: React.ChangeEvent<HTMLInputElement>, isSplit: boolean) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsScanning(true);
    setScanStatus('idle');
    try {
      const { base64, mimeType } = await compressImageForOcr(file);
      const result = await scanReceipt(base64, mimeType);
      
      if (result) {
        setScanStatus('success');
        setScanSuccessInfo({
          store: result.store || '熱門店家',
          amount: result.amount || 0,
          itemCount: result.items ? result.items.length : 0,
        });
        if (isSplit) {
          setSplitForm(prev => ({
            ...prev,
            amount: result.amount ? result.amount.toString() : prev.amount,
            name: result.store || '熱門景點/餐廳',
            date: result.date ? normalizeDateInput(result.date) : prev.date,
          }));
        } else {
          setFormData(prev => ({
            ...prev,
            amount: result.amount ? result.amount.toString() : prev.amount,
            preTaxAmount: result.preTaxAmount ? result.preTaxAmount.toString() : '',
            name: result.store ? result.store : prev.name,
            store: result.store || '',
            date: result.date ? normalizeDateInput(result.date) : prev.date,
            items: (result.items || []).filter(i => i.price > 0 || i.name)
          }));
        }
        if (scanResetTimerRef.current) clearTimeout(scanResetTimerRef.current);
        scanResetTimerRef.current = setTimeout(() => setScanStatus('idle'), 5000);
      } else {
        setScanStatus('error');
        alert('辨識失敗，請確保照片清晰並再次嘗試。');
      }
    } catch (err: any) {
      console.error("Scanning Error:", err);
      setScanStatus('error');
      const msg = err?.message || '';
      if (msg === 'NO_API_KEY_NEEDS_KEY') {
        setApiKeyInput(getStoredGeminiApiKey());
        setApiKeyNotice('請先設定個人的 Gemini API Key，即可直接拍照掃描發票！');
        setShowApiKeyModal(true);
      } else if (msg === 'INVALID_API_KEY') {
        setApiKeyInput(getStoredGeminiApiKey());
        setApiKeyNotice('目前的 Gemini API Key 無效或權限不足，請檢查後重新儲存。');
        setShowApiKeyModal(true);
      } else if (msg === 'QUOTA_EXCEEDED' || msg.includes('429')) {
        setApiKeyInput(getStoredGeminiApiKey());
        setApiKeyNotice('AI 辨識額度暫時已滿，請稍後再試或更換個人的 Gemini API Key。');
        setShowApiKeyModal(true);
      } else {
        alert(`辨識遭遇問題：${msg || '請確認發票照片清晰並重試'}`);
      }
    } finally {
      setIsScanning(false);
      e.target.value = '';
    }
  };

  const addExpense = async () => {
    const { name, amount, preTaxAmount, currency, category, date, store, items } = formData;
    const numAmount = parseFloat(amount);
    const numPreTax = preTaxAmount ? parseFloat(preTaxAmount) : undefined;
    
    if (!name.trim()) return alert('請輸入項目名稱');
    if (isNaN(numAmount)) return alert('請輸入有效金額');

    const formattedDate = normalizeDateInput(date);

    const newExp: any = {
      member: safeMemberIndex,
      name: name.trim(),
      amount: numAmount,
      currency,
      category,
      date: formattedDate,
      store: store || name.trim(),
      items,
      tripId: currentTrip.id,
      createdAt: new Date().toISOString(),
      userId: auth.currentUser?.uid || 'guest',
      order: Date.now()
    };

    if (numPreTax !== undefined && !isNaN(numPreTax)) {
      newExp.preTaxAmount = numPreTax;
    }

    try {
      await addDoc(collection(db, 'expenses'), newExp);
      setFormData({
        name: '',
        amount: '',
        preTaxAmount: '',
        date: getLocalDateString(),
        currency: currentTrip.currency,
        category: CATEGORIES[0],
        store: '',
        items: []
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'expenses');
    }
  };

  const addSplitExpense = async () => {
    const name = splitForm.name.trim();
    const amount = parseFloat(splitForm.amount);
    const participants = MEMBERS.filter((_, i) => splitChecked[i]);

    if (!name) return alert('請輸入活動名稱');
    if (isNaN(amount)) return alert('請輸入有效金額');
    if (participants.length === 0) return alert('請至少選擇一位分攤成員');

    const formattedDate = normalizeDateInput(splitForm.date);
    const payer = MEMBERS.includes(splitForm.payer) ? splitForm.payer : (MEMBERS[0] || '');

    const newSplit = {
      name,
      amount,
      currency: splitForm.currency,
      payer,
      participants,
      date: formattedDate,
      tripId: currentTrip.id,
      createdAt: new Date().toISOString(),
      userId: auth.currentUser?.uid || 'guest',
      order: Date.now()
    };

    try {
      await addDoc(collection(db, 'splitExpenses'), newSplit);
      setSplitForm(prev => ({
        ...prev,
        name: '',
        amount: ''
      }));
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'splitExpenses');
    }
  };

  const convert = useCallback((amount: number, from: CurrencyType | string, to: CurrencyType | string) => {
    if (from === to) return amount;
    let twd = amount;
    if (from === 'JPY') twd = amount * JPY_TWD;
    else if (from === 'KRW') twd = amount * KRW_TWD;

    if (to === 'TWD') return twd;
    if (to === 'JPY') return twd / JPY_TWD;
    if (to === 'KRW') return twd / KRW_TWD;
    return twd;
  }, []);

  const format = useCallback((amount: number, curr: CurrencyType | string) => {
    const symbol = curr === 'JPY' ? '¥' : curr === 'KRW' ? '₩' : '$';
    return `${symbol}${Math.round(amount).toLocaleString()}`;
  }, []);

  const tripExpenses = useMemo(() => expenses.filter(e => {
    if (currentTrip.id === 'osaka') {
      return !e.tripId || e.tripId === 'osaka';
    }
    return e.tripId === currentTrip.id;
  }), [expenses, currentTrip.id]);

  const tripSplitExpenses = useMemo(() => splitExpenses.filter(e => {
    if (currentTrip.id === 'osaka') {
      return !e.tripId || e.tripId === 'osaka';
    }
    return e.tripId === currentTrip.id;
  }), [splitExpenses, currentTrip.id]);

  const sortByDateAndOrder = useCallback(<T extends { date?: string; order?: number }>(list: T[]) => {
    return [...list].sort((a, b) => {
      const dateA = a.date ? new Date(a.date).getTime() : 0;
      const dateB = b.date ? new Date(b.date).getTime() : 0;
      const timeA = isNaN(dateA) ? 0 : dateA;
      const timeB = isNaN(dateB) ? 0 : dateB;
      if (timeB !== timeA) return timeB - timeA;
      const orderA = a.order ?? 0;
      const orderB = b.order ?? 0;
      return orderB - orderA;
    });
  }, []);

  const memberExpenses = useMemo(() => {
    const filtered = tripExpenses.filter(e => {
      const mId = typeof e.member === 'string' ? parseInt(e.member, 10) : e.member;
      return mId === safeMemberIndex;
    });
    return sortByDateAndOrder(filtered);
  }, [tripExpenses, safeMemberIndex, sortByDateAndOrder]);

  const sortedSplitExpenses = useMemo(
    () => sortByDateAndOrder(tripSplitExpenses),
    [tripSplitExpenses, sortByDateAndOrder]
  );

  const totalPersonal = useMemo(
    () => memberExpenses.reduce((acc, e) => acc + convert(e.amount, e.currency, currency), 0),
    [memberExpenses, convert, currency]
  );

  const stripYear = (dateStr: string) => {
    const parts = dateStr.split(/[/-]/);
    if (parts.length === 3) {
      if (parts[0].length === 4) return `${parts[1]}/${parts[2]}`;
      if (parts[2].length === 4) return `${parts[0]}/${parts[1]}`;
    }
    return dateStr;
  };

  const updateExpenseCategory = async (id: string, newCategory: string) => {
    try {
      await updateDoc(doc(db, 'expenses', id), { category: newCategory });
      setEditingCategoryId(null);
    } catch (error) {
      console.error("Category update failed:", error);
    }
  };

  const moveMemberExpense = async (id: string, direction: 'up' | 'down') => {
    const index = memberExpenses.findIndex(e => e.id === id);
    if (index === -1) return;
    
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= memberExpenses.length) return;

    const item1 = memberExpenses[index];
    const item2 = memberExpenses[targetIndex];
    // Primary sort is by date, so only swap order between items on the same date
    if (item1.date !== item2.date) return;

    let nextOrder1 = item2.order ?? (Date.now() - targetIndex);
    let nextOrder2 = item1.order ?? (Date.now() - index);
    if (nextOrder1 === nextOrder2) {
      if (direction === 'up') nextOrder1 += 1;
      else nextOrder2 += 1;
    }

    try {
      await Promise.all([
        updateDoc(doc(db, 'expenses', String(item1.id)), { order: nextOrder1 }),
        updateDoc(doc(db, 'expenses', String(item2.id)), { order: nextOrder2 })
      ]);
    } catch (error) {
      console.error("Order update failed:", error);
    }
  };

  const moveSplitExpense = async (id: string, direction: 'up' | 'down') => {
    const index = sortedSplitExpenses.findIndex(e => e.id === id);
    if (index === -1) return;
    
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= sortedSplitExpenses.length) return;

    const item1 = sortedSplitExpenses[index];
    const item2 = sortedSplitExpenses[targetIndex];
    // Primary sort is by date, so only swap order between items on the same date
    if (item1.date !== item2.date) return;

    let nextOrder1 = item2.order ?? (Date.now() - targetIndex);
    let nextOrder2 = item1.order ?? (Date.now() - index);
    if (nextOrder1 === nextOrder2) {
      if (direction === 'up') nextOrder1 += 1;
      else nextOrder2 += 1;
    }

    try {
      await Promise.all([
        updateDoc(doc(db, 'splitExpenses', String(item1.id)), { order: nextOrder1 }),
        updateDoc(doc(db, 'splitExpenses', String(item2.id)), { order: nextOrder2 })
      ]);
    } catch (error) {
      console.error("Order update failed:", error);
    }
  };

  const exportSplitToExcel = async () => {
    const XLSX = await import('xlsx');
    // 1. Prepare Detailed List
    const detailedData = [...tripSplitExpenses].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()).map(se => ({
      '日期': se.date,
      '項目': se.name,
      '付款人': se.payer,
      '參與分攤人員': (se.participants || []).join(', '),
      '原始金額': se.amount,
      '幣別': se.currency,
      [`轉換金額(${currency})`]: Math.round(convert(se.amount, se.currency, currency))
    }));

    // 2. Prepare Member Summary
    const individualBreakdown = MEMBERS.map((m) => {
      let paid = 0;
      let share = 0;
      tripSplitExpenses.forEach(se => {
        const count = se.participants?.length || 0;
        const disp = convert(se.amount, se.currency, currency);
        if (se.payer === m) paid += disp;
        if (count > 0 && se.participants.includes(m)) share += disp / count;
      });
      return {
        '成員': m,
        [`代墊金額(${currency})`]: Math.round(paid),
        [`應付份額(${currency})`]: Math.round(share),
        [`最終結餘(${currency})`]: Math.round(paid - share)
      };
    });

    const wb = XLSX.utils.book_new();
    const wsDetails = XLSX.utils.json_to_sheet(detailedData);
    XLSX.utils.book_append_sheet(wb, wsDetails, "團體分帳總表");

    MEMBERS.forEach(m => {
      const memberDetails = tripSplitExpenses
        .filter(se => se.payer === m || (se.participants || []).includes(m))
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
        .map(se => {
          const count = se.participants?.length || 0;
          const totalInDisplayCurrency = convert(se.amount, se.currency, currency);
          const myShareInDisplayCurrency = count > 0 && se.participants.includes(m) ? totalInDisplayCurrency / count : 0;
          const myPaymentInDisplayCurrency = se.payer === m ? totalInDisplayCurrency : 0;
          
          return {
            '日期': se.date,
            '項目': se.name,
            '角色': se.payer === m ? ((se.participants || []).includes(m) ? '付款人+參與者' : '僅代墊') : '參與者',
            [`原始總額(${se.currency})`]: se.amount,
            [`個人代墊(${currency})`]: Math.round(myPaymentInDisplayCurrency),
            [`個人應付(${currency})`]: Math.round(myShareInDisplayCurrency),
            [`收支差額(${currency})`]: Math.round(myPaymentInDisplayCurrency - myShareInDisplayCurrency)
          };
        });
      
      const wsMember = XLSX.utils.json_to_sheet(memberDetails);
      XLSX.utils.book_append_sheet(wb, wsMember, `${m}對帳單`);
    });

    const wsSummary = XLSX.utils.json_to_sheet(individualBreakdown);
    XLSX.utils.book_append_sheet(wb, wsSummary, "個人結算匯總");

    XLSX.writeFile(wb, `${currentTrip.name}_團體分帳報告_${getLocalDateString()}.xlsx`);
  };

  const exportPersonalToExcel = async () => {
    const XLSX = await import('xlsx');
    const detailedData = [...memberExpenses].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()).map(e => ({
      '日期': e.date,
      '類別': e.category,
      '項目': e.name,
      '由': e.store || '-',
      '原始金額': e.amount,
      '幣別': e.currency,
      [`轉換金額(${currency})`]: Math.round(convert(e.amount, e.currency, currency))
    }));

    const categoryTotals: Record<string, number> = {};
    memberExpenses.forEach(e => {
      const val = convert(e.amount, e.currency, currency);
      categoryTotals[e.category] = (categoryTotals[e.category] || 0) + val;
    });
    
    const summaryData = Object.entries(categoryTotals).map(([cat, total]) => ({
      '類別': cat,
      [`總支出(${currency})`]: Math.round(total)
    }));

    const wb = XLSX.utils.book_new();
    const wsDetails = XLSX.utils.json_to_sheet(detailedData);
    const wsSummary = XLSX.utils.json_to_sheet(summaryData);

    XLSX.utils.book_append_sheet(wb, wsDetails, "個人支出明細");
    XLSX.utils.book_append_sheet(wb, wsSummary, "支出類別明細");

    XLSX.writeFile(wb, `${currentTrip.name}_個人支出_${currentMemberName}_${getLocalDateString()}.xlsx`);
  };

  const pieData = useMemo(() => {
    const categoryTotals: Record<string, number> = {};
    memberExpenses.forEach(e => {
      const amt = convert(e.amount, e.currency, currency);
      categoryTotals[e.category] = (categoryTotals[e.category] || 0) + amt;
    });
    return Object.entries(categoryTotals).map(([name, value]) => ({ name, value }));
  }, [memberExpenses, convert, currency]);

  const totalPieValue = useMemo(
    () => pieData.reduce((acc, curr) => acc + curr.value, 0),
    [pieData]
  );

  const CATEGORY_COLORS = [
    '#f59e0b', // food
    '#8b5cf6', // transportation
    '#10b981', // sight
    '#f43f5e', // shop
    '#d97706', // housing
    '#94a3b8', // other
  ];

  return (
    <div className="p-6 pb-24 space-y-12">
      {/* Header */}
      <div className="flex justify-between items-start mb-12 gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Wallet className="w-5 h-5 text-primary" />
            <h1 className="text-3xl font-black tracking-tighter uppercase text-zinc-800">
              支出管理
            </h1>
          </div>
          <p className="text-[10px] font-bold text-zinc-400 tracking-[0.3em] uppercase pl-1">
            Budget Tracking
          </p>
          <div className="mt-3 flex items-center gap-2">
            <div className="h-px w-4 bg-rose-200" />
            <p className="text-sm font-serif font-bold text-rose-500 tracking-wider">
              {currentTrip.id === 'jeju' ? '「濟州很好買，記帳不超支」' : '「日本是免稅，不是免費」'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setApiKeyInput(getStoredGeminiApiKey());
            setApiKeyNotice('');
            setShowApiKeyModal(true);
          }}
          className="flex items-center gap-1.5 px-3 py-2 bg-surface border border-border hover:border-primary text-[10px] font-black tracking-wider text-zinc-600 hover:text-primary transition-colors shrink-0"
          title="設定個人 Gemini API Key（供 GitHub Pages 掃發票使用）"
        >
          <Key className="w-3.5 h-3.5" />
          <span>AI 金鑰</span>
          <span
            className={cn(
              "w-2 h-2 rounded-full",
              hasLocalKey ? "bg-emerald-500" : "bg-zinc-300"
            )}
          />
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-col gap-2">
        <div className="flex bg-surface border border-border p-1">
          <button 
            onClick={() => setTab('personal')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 py-3 text-xs font-black uppercase tracking-widest transition-all",
              tab === 'personal' ? "bg-primary text-white shadow-lg" : "text-zinc-400"
            )}
          >
            <User className="w-3.5 h-3.5" /> 個人支出
          </button>
          <button 
            onClick={() => setTab('split')}
            className={cn(
              "flex-1 flex items-center justify-center gap-2 py-3 text-xs font-black uppercase tracking-widest transition-all",
              tab === 'split' ? "bg-primary text-white shadow-lg" : "text-zinc-400"
            )}
          >
            <Users className="w-3.5 h-3.5" /> 團隊分帳
          </button>
        </div>
        
      </div>

      <AnimatePresence mode="wait">
        {tab === 'personal' ? (
          <div className="space-y-12">
            {/* Member Toggle - Always visible in Personal Tab */}
            <div className="flex flex-col gap-4">
              <span className="text-xs font-black tracking-[0.2em] uppercase text-zinc-400 border-l-2 border-primary pl-3">選擇成員</span>
              <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                {MEMBERS.map((m, i) => {
                  return (
                    <button
                      key={m}
                      onClick={() => setCurrentMember(i)}
                      style={{ 
                        backgroundColor: safeMemberIndex === i ? MEMBER_COLORS[i] : undefined,
                        borderColor: safeMemberIndex === i ? MEMBER_COLORS[i] : undefined,
                        color: safeMemberIndex === i ? 'white' : undefined 
                      }}
                      className={cn(
                        "flex-shrink-0 px-5 py-2 text-xs font-bold uppercase tracking-[0.2em] border transition-all flex items-center gap-2",
                        safeMemberIndex !== i && "bg-surface border-border text-zinc-400"
                      )}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>

            <motion.div
                key="personal"
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                className="space-y-12"
              >
                {/* Form moved inside the content block, Member Toggle moved out */}
                <div className="space-y-6">
              <div 
                onClick={() => fileInputRef.current?.click()}
                className="flex flex-col items-center justify-center py-6 border border-border bg-surface font-black uppercase tracking-widest cursor-pointer group shadow-sm hover:bg-white transition-all gap-2 relative overflow-hidden"
              >
                {isScanning && (
                  <motion.div 
                    initial={{ x: '-100%' }}
                    animate={{ x: '100%' }}
                    transition={{ repeat: Infinity, duration: 1.5, ease: 'linear' }}
                    className="absolute top-0 left-0 w-full h-1 bg-primary/20"
                  />
                )}
                
                {isScanning ? (
                  <div className="flex flex-col items-center gap-2 text-primary">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span className="text-[10px] animate-pulse">AI 正在解析發票/收據...</span>
                  </div>
                ) : scanStatus === 'success' ? (
                  <div className="flex items-center gap-2 text-emerald-600">
                    <CheckCircle2 className="w-5 h-5" />
                    <span className="text-[10px]">辨識完成！</span>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-3 text-zinc-400 group-hover:text-primary transition-colors">
                      <Camera className="w-5 h-5" />
                      <span className="text-xs">智能辨識發票與收據</span>
                    </div>
                    <span className="text-[8px] text-zinc-300 font-bold tracking-[0.2em]">
                      FAST SCAN // GEMINI MULTILINGUAL OCR
                    </span>
                  </>
                )}
                <input type="file" ref={fileInputRef} onChange={(e) => handleScan(e, false)} className="hidden" accept="image/*" />
              </div>

              <AnimatePresence>
                {scanSuccessInfo && (
                  <motion.div 
                    initial={{ opacity: 0, y: -5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -5 }}
                    className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold rounded flex items-center justify-between shadow-sm"
                  >
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>🎉 已帶入：<b>{scanSuccessInfo.store}</b> (${scanSuccessInfo.amount.toLocaleString()}{scanSuccessInfo.itemCount > 0 ? `，含 ${scanSuccessInfo.itemCount} 項明細` : ''})</span>
                    </div>
                    <button onClick={() => setScanSuccessInfo(null)} className="text-emerald-600 hover:text-emerald-800 text-xs font-bold px-1">✕</button>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <input 
                    value={formData.name}
                    onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                    type="text" 
                    placeholder="項目 / 店家" 
                    className="bg-surface border border-border px-4 py-4 text-sm font-black uppercase tracking-widest outline-none focus:border-primary transition-colors placeholder:text-zinc-300 text-zinc-800" 
                  />
                  <input 
                    value={formData.date}
                    onChange={(e) => setFormData(prev => ({ ...prev, date: e.target.value }))}
                    type="date" 
                    className="bg-surface border border-border px-4 py-4 text-xs font-black uppercase tracking-widest text-zinc-800 outline-none focus:border-primary" 
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-[9px] font-black uppercase tracking-widest text-zinc-400 pl-1">總金額</label>
                    <input 
                      value={formData.amount}
                      onChange={(e) => setFormData(prev => ({ ...prev, amount: e.target.value }))}
                      type="number" 
                      inputMode="decimal" 
                      placeholder="總金額" 
                      className="w-full bg-surface border border-border px-4 py-4 text-sm font-black uppercase tracking-widest outline-none focus:border-primary text-zinc-800 placeholder:text-zinc-300" 
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[9px] font-black uppercase tracking-widest text-zinc-400 pl-1">已稅金額</label>
                    <input 
                      value={formData.preTaxAmount}
                      onChange={(e) => setFormData(prev => ({ ...prev, preTaxAmount: e.target.value }))}
                      type="number" 
                      inputMode="decimal" 
                      placeholder="已稅金額" 
                      className="w-full bg-surface border border-border px-4 py-4 text-sm font-black uppercase tracking-widest outline-none focus:border-primary text-zinc-800 placeholder:text-zinc-300" 
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <select 
                    value={formData.currency}
                    onChange={(e) => setFormData(prev => ({ ...prev, currency: e.target.value as CurrencyType }))}
                    className="bg-surface border border-border px-4 py-4 text-xs font-black uppercase tracking-widest text-zinc-800 outline-none focus:border-primary"
                  >
                    <option value={currentTrip.currency}>{currentTrip.currency} {currentTrip.currencySymbol}</option>
                    <option value="TWD">TWD $</option>
                  </select>
                  <select 
                    value={formData.category}
                    onChange={(e) => setFormData(prev => ({ ...prev, category: e.target.value }))}
                    className="bg-surface border border-border px-4 py-4 text-xs font-black uppercase tracking-widest outline-none focus:border-primary text-zinc-800"
                  >
                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>

                <AnimatePresence>
                  {formData.items.length > 0 && (
                    <motion.div 
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden bg-bg-dark border border-dashed border-border p-4 rounded-lg"
                    >
                      <div className="text-[10px] font-black uppercase tracking-widest text-zinc-400 mb-3 flex items-center justify-between">
                        <div className="flex items-center gap-2"><List className="w-3 h-3" /> 辨識出的明細與翻譯</div>
                        <button 
                          onClick={() => setFormData(p => ({ ...p, items: [...p.items, { name: '手動新增', translatedName: '手動新增', price: 0 }] }))}
                          className="flex items-center gap-1 text-[9px] text-primary hover:underline font-black"
                        >
                          <Plus className="w-2.5 h-2.5" /> 新增項
                        </button>
                      </div>
                      <div className="space-y-2">
                        {formData.items.map((item, idx) => (
                          <motion.div 
                            key={item.name + idx} 
                            layout
                            className="flex justify-between items-center group bg-white/50 p-2 rounded border border-transparent hover:border-primary/20 transition-all"
                          >
                            <div className="flex items-center gap-2 flex-1">
                              <div className="flex flex-col gap-0.5 items-center justify-center border-r border-border/30 pr-2 mr-1">
                                <button 
                                  onClick={() => {
                                    if (idx === 0) return;
                                    const next = [...formData.items];
                                    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                    setFormData(p => ({ ...p, items: next }));
                                  }}
                                  disabled={idx === 0}
                                  className="p-0.5 hover:text-primary text-zinc-400 disabled:opacity-10 transition-colors"
                                >
                                  <ChevronUp className="w-3.5 h-3.5" />
                                </button>
                                <button 
                                  onClick={() => {
                                    if (idx === formData.items.length - 1) return;
                                    const next = [...formData.items];
                                    [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                    setFormData(p => ({ ...p, items: next }));
                                  }}
                                  disabled={idx === formData.items.length - 1}
                                  className="p-0.5 hover:text-primary text-zinc-400 disabled:opacity-10 transition-colors"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <div className="flex flex-col flex-1 pl-1">
                                <input 
                                  value={item.translatedName || item.name}
                                  onChange={(e) => {
                                    const next = [...formData.items];
                                    next[idx] = { ...next[idx], translatedName: e.target.value };
                                    setFormData(p => ({ ...p, items: next }));
                                  }}
                                  className="text-xs font-bold text-zinc-800 bg-transparent outline-none focus:text-primary"
                                />
                                <span className="text-[8px] text-zinc-400 font-medium">{item.name}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              <input 
                                type="number"
                                value={item.price}
                                onChange={(e) => {
                                  const next = [...formData.items];
                                  next[idx] = { ...next[idx], price: parseFloat(e.target.value) || 0 };
                                  setFormData(p => ({ ...p, items: next }));
                                }}
                                className="text-xs font-black font-mono text-zinc-500 bg-transparent w-16 text-right outline-none focus:text-primary"
                              />
                              <button 
                                onClick={() => setFormData(prev => ({ ...prev, items: prev.items.filter((_, i) => i !== idx) }))}
                                className="text-zinc-300 hover:text-rose-500 transition-colors"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </motion.div>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                <button 
                  onClick={addExpense} 
                  className="w-full py-5 text-sm font-black uppercase tracking-[0.2em] shadow-lg active:scale-95 transition-all text-white bg-primary"
                >
                  登記支出
                </button>
              </div>
            </div>

            {/* List */}
            <div className="space-y-8">
              <div className="flex justify-between items-center border-b border-border pb-4">
                <div className="flex flex-col">
                  <h3 className="text-lg font-black tracking-tighter uppercase text-zinc-800">{currentMemberName} 的帳本</h3>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold text-zinc-400 tracking-wider">
                      本頁面: {memberExpenses.length} 筆 / {currentTrip.name}總計: {tripExpenses.length} 筆
                    </span>
                    {!isCloudConnected ? (
                      <Loader2 className="w-3 h-3 animate-spin text-primary" />
                    ) : (
                      <span className="flex items-center gap-1 text-[8px] font-black text-emerald-600 uppercase tracking-widest bg-emerald-50 px-2 py-0.5">
                        <CheckCircle2 className="w-2.5 h-2.5" /> 雲端已連線
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex gap-2">
                  {targetCurrencies.map(c => (
                    <button 
                      key={c}
                      onClick={() => setCurrency(c)}
                      className={cn(
                        "text-xs font-black px-3 py-1 uppercase tracking-widest transition-all",
                        currency === c ? "text-white" : "text-zinc-400 hover:text-zinc-600"
                      )}
                      style={currency === c ? { backgroundColor: currentTrip.themeColor } : undefined}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-surface text-zinc-900 p-8 text-center flex flex-col items-center border border-border shadow-sm">
                <span className="text-xs font-bold uppercase tracking-[0.3em] mb-2 text-zinc-400">個人累計支出 // {currency}</span>
                <div 
                  className="text-6xl font-black tracking-tighter"
                  style={{ color: MEMBER_COLORS[safeMemberIndex] }}
                >
                  {format(totalPersonal, currency)}
                </div>
                
                <div className="mt-6 flex items-center gap-2">
                  <button 
                    onClick={() => setShowAnalytics(true)}
                    className="flex items-center gap-2 px-6 py-2 border border-border hover:bg-zinc-50 transition-colors text-[10px] font-black uppercase tracking-widest text-zinc-600 shadow-sm"
                  >
                    <PieChart className="w-3 h-3 text-primary" /> 消費分析
                  </button>
                  <button 
                    onClick={exportPersonalToExcel}
                    className="flex items-center gap-2 px-6 py-2 border border-border hover:bg-zinc-50 transition-colors text-[10px] font-black uppercase tracking-widest text-emerald-600 shadow-sm"
                  >
                    <Download className="w-3 h-3" /> 匯出 EXCEL
                  </button>
                </div>
              </div>

              <div className="space-y-4">
                {memberExpenses.length === 0 ? (
                  <div className="text-center py-12 space-y-4">
                    <div className="text-zinc-300 text-xs font-black uppercase tracking-widest">查無交易紀錄</div>
                    {tripExpenses.length > 0 && (
                      <div className="bg-bg-dark border border-dashed border-border p-4 max-w-xs mx-auto">
                        <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mb-3">其他成員有資料：</p>
                        <div className="flex flex-wrap justify-center gap-2">
                          {MEMBERS.map((m, idx) => {
                            const count = tripExpenses.filter(e => {
                               const mId = typeof e.member === 'string' ? parseInt(e.member, 10) : e.member;
                               return mId === idx;
                            }).length;
                            if (count === 0 || idx === safeMemberIndex) return null;
                            return (
                              <button 
                                key={m}
                                onClick={() => setCurrentMember(idx)}
                                className="px-2 py-1 bg-zinc-100 text-zinc-500 text-[9px] font-black border border-border hover:border-primary hover:text-primary transition-all"
                              >
                                {m} ({count} 筆)
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  memberExpenses.map((e, idx) => {
                    const canMoveUp = idx > 0 && memberExpenses[idx - 1].date === e.date;
                    const canMoveDown = idx < memberExpenses.length - 1 && memberExpenses[idx + 1].date === e.date;
                    return (
                    <motion.div 
                      key={e.id}
                      layout
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="flex gap-4 items-center group py-4 border-b border-border/50 bg-bg-dark"
                    >
                      <div className="flex flex-col gap-1 items-center justify-center border-r border-border/30 pr-3 mr-1">
                        <button 
                          onClick={() => moveMemberExpense(String(e.id), 'up')}
                          disabled={!canMoveUp}
                          title={canMoveUp ? '同日期內向上移動' : '僅可調整同日期內的順序'}
                          className="p-1 hover:text-primary text-zinc-400 disabled:opacity-10 transition-colors"
                        >
                          <ChevronUp className="w-5 h-5" />
                        </button>
                        <button 
                          onClick={() => moveMemberExpense(String(e.id), 'down')}
                          disabled={!canMoveDown}
                          title={canMoveDown ? '同日期內向下移動' : '僅可調整同日期內的順序'}
                          className="p-1 hover:text-primary text-zinc-400 disabled:opacity-10 transition-colors"
                        >
                          <ChevronDown className="w-5 h-5" />
                        </button>
                      </div>
                      <div className="text-[10px] font-black uppercase tracking-widest text-zinc-300 vertical-text origin-center -rotate-90 w-4">{stripYear(e.date)}</div>
                      <div className="flex-1 min-w-0">
                        <div className="relative inline-block mb-1">
                          <button 
                            onClick={() => setEditingCategoryId(editingCategoryId === String(e.id) ? null : String(e.id))}
                            className={cn(
                              "text-[10px] font-black uppercase tracking-[0.2em] px-2 py-0.5 border border-transparent hover:border-current transition-all",
                              e.category.includes('餐飲') ? 'text-orange-500 bg-orange-50/50' :
                              e.category.includes('交通') ? 'text-violet-500 bg-violet-50/50' :
                              e.category.includes('景點') ? 'text-emerald-500 bg-emerald-50/50' :
                              e.category.includes('購物') ? 'text-rose-500 bg-rose-50/50' :
                              e.category.includes('住宿') ? 'text-amber-600 bg-amber-50/50' : 'text-zinc-400 bg-zinc-50'
                            )}
                          >
                            {e.category}
                          </button>
                          
                          <AnimatePresence>
                            {editingCategoryId === String(e.id) && (
                              <>
                                <div 
                                  className="fixed inset-0 z-40" 
                                  onClick={() => setEditingCategoryId(null)} 
                                />
                                <motion.div 
                                  initial={{ opacity: 0, y: -10 }}
                                  animate={{ opacity: 1, y: 0 }}
                                  exit={{ opacity: 0, y: -10 }}
                                  className="absolute left-0 top-full mt-1 z-50 bg-white border border-border shadow-xl p-1 grid grid-cols-2 gap-1 w-48"
                                >
                                  {CATEGORIES.map(c => (
                                    <button
                                      key={c}
                                      onClick={() => updateExpenseCategory(String(e.id), c)}
                                      className={cn(
                                        "text-[9px] font-bold px-2 py-1.5 text-left uppercase tracking-widest hover:bg-zinc-50 transition-colors",
                                        e.category === c ? "text-primary bg-zinc-50" : "text-zinc-500"
                                      )}
                                    >
                                      {c}
                                    </button>
                                  ))}
                                </motion.div>
                              </>
                            )}
                          </AnimatePresence>
                        </div>
                        <div className="text-base font-black tracking-tight uppercase text-zinc-800 truncate">{e.name}</div>
                        {e.store && e.store !== e.name && <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">{e.store}</div>}
                        
                        {(e.preTaxAmount || (e.items && e.items.length > 0)) && (
                          <div className="mt-2 text-[10px] font-bold uppercase overflow-hidden">
                            <div className="flex gap-4 mb-1">
                              {e.preTaxAmount && <span className="text-zinc-500">已稅: {format(e.preTaxAmount, e.currency)}</span>}
                              <button 
                                onClick={() => setShowItemsFor(showItemsFor === e.id ? null : e.id)}
                                className="text-primary hover:underline transition-colors"
                              >
                                {showItemsFor === e.id ? '隱藏明細' : `顯示 ${e.items?.length || 0} 項明細`}
                              </button>
                            </div>
                            <AnimatePresence>
                              {showItemsFor === e.id && e.items && (
                                <motion.div 
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: 'auto', opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  className="mt-2 space-y-1 pl-2 border-l-2 border-primary/20"
                                >
                                  {e.items.map((item, idx) => (
                                    <div key={idx} className="flex justify-between items-start py-1 border-b border-zinc-100 last:border-0">
                                      <div className="flex flex-col">
                                        <span className="text-zinc-600">{item.translatedName || item.name}</span>
                                        <span className="text-[8px] text-zinc-400 leading-none">{item.name}</span>
                                      </div>
                                      <span className="text-zinc-400 font-mono">{format(item.price, e.currency)}</span>
                                    </div>
                                  ))}
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        )}
                      </div>
                        <div className="text-right flex items-center gap-4">
                          <div className="text-base font-black font-mono text-zinc-800">{format(convert(e.amount, e.currency, currency), currency)}</div>
                          <button 
                            onClick={async () => {
                              try {
                                await deleteDoc(doc(db, 'expenses', String(e.id)));
                              } catch (error) {
                                handleFirestoreError(error, OperationType.DELETE, `expenses/${e.id}`);
                              }
                            }} 
                            className="text-zinc-300 hover:text-primary transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                    </motion.div>
                    );
                  })
                )}
              </div>
            </div>
          </motion.div>
      </div>
    ) : (
          <motion.div
            key="split"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="space-y-12"
          >
            {/* Split Form */}
            <div className="space-y-10">
              <div 
                onClick={() => splitFileInputRef.current?.click()}
                className="flex flex-col items-center justify-center py-6 border border-border bg-surface font-black uppercase tracking-widest cursor-pointer group shadow-sm hover:bg-white transition-all gap-2 relative overflow-hidden"
              >
                {isScanning && (
                   <motion.div 
                    initial={{ x: '-100%' }}
                    animate={{ x: '100%' }}
                    transition={{ repeat: Infinity, duration: 1.5, ease: 'linear' }}
                    className="absolute top-0 left-0 w-full h-1 bg-emerald-600/20"
                  />
                )}
                <div className="flex items-center gap-3 text-zinc-400 group-hover:text-emerald-600 transition-colors">
                  <Camera className="w-5 h-5" />
                  <span className="text-xs">掃描團體帳單 / 收據</span>
                </div>
                <input type="file" ref={splitFileInputRef} onChange={(e) => handleScan(e, true)} className="hidden" accept="image/*" />
              </div>

              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <input
                    id="splitName"
                    type="text"
                    value={splitForm.name}
                    onChange={(e) => setSplitForm(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="活動名稱"
                    className="bg-surface border border-border px-4 py-4 text-sm font-black uppercase tracking-widest outline-none focus:border-primary text-zinc-800 placeholder:text-zinc-300"
                  />
                  <input
                    id="splitDate"
                    type="date"
                    value={splitForm.date}
                    onChange={(e) => setSplitForm(prev => ({ ...prev, date: e.target.value }))}
                    className="bg-surface border border-border px-4 py-4 text-xs font-black uppercase tracking-widest text-zinc-800 outline-none focus:border-primary"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <input
                    id="splitAmount"
                    type="number"
                    inputMode="decimal"
                    value={splitForm.amount}
                    onChange={(e) => setSplitForm(prev => ({ ...prev, amount: e.target.value }))}
                    placeholder="總費用"
                    className="bg-surface border border-border px-4 py-4 text-sm font-black uppercase tracking-widest outline-none focus:border-primary text-zinc-800 placeholder:text-zinc-300"
                  />
                  <select
                    id="splitCurrency"
                    value={splitForm.currency}
                    onChange={(e) => setSplitForm(prev => ({ ...prev, currency: e.target.value as CurrencyType }))}
                    className="bg-surface border border-border px-4 py-4 text-xs font-black uppercase tracking-widest text-zinc-800 outline-none focus:border-primary"
                  >
                    <option value={currentTrip.currency}>{currentTrip.currency} {currentTrip.currencySymbol}</option>
                    <option value="TWD">TWD $</option>
                  </select>
                </div>
                
                <div className="space-y-3">
                  <label className="text-xs font-black tracking-[0.2em] uppercase text-zinc-400 border-l-2 border-primary pl-3">付款人</label>
                  <select
                    id="splitPayer"
                    value={splitForm.payer}
                    onChange={(e) => setSplitForm(prev => ({ ...prev, payer: e.target.value }))}
                    className="w-full bg-surface border border-border px-4 py-4 text-xs font-black uppercase tracking-widest outline-none focus:border-primary text-zinc-800"
                  >
                    {MEMBERS.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>

                <div className="space-y-3">
                  <label className="text-xs font-black tracking-[0.2em] uppercase text-zinc-400 border-l-2 border-primary pl-3">分攤成員</label>
                  <div className="flex flex-wrap gap-2">
                    {MEMBERS.map((m, i) => (
                      <button
                        key={m+'check'}
                        onClick={() => {
                          const next = [...splitChecked];
                          next[i] = !next[i];
                          setSplitChecked(next);
                        }}
                        className={cn(
                          "px-4 py-2 text-xs font-bold uppercase tracking-[0.2em] transition-all border",
                          splitChecked[i] ? "bg-emerald-600 text-white border-emerald-600" : "bg-surface border-border text-zinc-400"
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <button 
                  onClick={addSplitExpense} 
                  className="w-full py-5 text-sm font-black uppercase tracking-[0.2em] shadow-xl active:scale-95 transition-all text-white bg-emerald-600"
                >
                  儲存活動支出
                </button>
              </div>
            </div>

            <div className="space-y-8">
              <div className="flex justify-between items-center border-b border-border pb-4">
                <div className="flex flex-col">
                  <h3 className="text-lg font-black tracking-tighter uppercase text-zinc-800">結算報告</h3>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold text-zinc-400 tracking-wider">合計: {tripSplitExpenses.length} 筆資料</span>
                    <button 
                      onClick={exportSplitToExcel}
                      className="flex items-center gap-1.5 text-[9px] font-black text-emerald-600 uppercase tracking-widest hover:underline"
                    >
                      <Download className="w-3 h-3" /> 匯出 Excel
                    </button>
                  </div>
                </div>
                <div className="flex gap-2">
                  {targetCurrencies.map(c => (
                    <button 
                      key={c}
                      onClick={() => setCurrency(c)}
                      className={cn(
                        "text-xs font-black px-3 py-1 uppercase tracking-widest transition-all",
                        currency === c ? "text-white" : "text-zinc-400 hover:text-zinc-600"
                      )}
                      style={currency === c ? { backgroundColor: currentTrip.themeColor } : undefined}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              {/* Balances */}
              {(() => {
                const currentBalances = MEMBERS.reduce((acc, m) => {
                  let bal = 0;
                  tripSplitExpenses.forEach(se => {
                    const count = se.participants?.length || 0;
                    const disp = convert(se.amount, se.currency, currency);
                    if (se.payer === m) bal += disp;
                    if (count > 0 && se.participants.includes(m)) bal -= disp / count;
                  });
                  acc[m] = bal;
                  return acc;
                }, {} as Record<string, number>);

                const settlements = (() => {
                  const dWork = Object.entries(currentBalances)
                    .filter(([_, b]) => b < -0.9)
                    .map(([n, b]) => ({ n, b: Math.abs(b) }))
                    .sort((a, b) => b.b - a.b);
                  const cWork = Object.entries(currentBalances)
                    .filter(([_, b]) => b > 0.9)
                    .map(([n, b]) => ({ n, b }))
                    .sort((a, b) => b.b - a.b);
                  
                  const res: { from: string; to: string; amount: number }[] = [];
                  let d = 0, c = 0;
                  while (d < dWork.length && c < cWork.length) {
                    const amt = Math.min(dWork[d].b, cWork[c].b);
                    res.push({ from: dWork[d].n, to: cWork[c].n, amount: amt });
                    dWork[d].b -= amt;
                    cWork[c].b -= amt;
                    if (dWork[d].b < 0.9) d++;
                    if (cWork[c].b < 0.9) c++;
                  }
                  return res;
                })();

                const totalGroupExpense = tripSplitExpenses.reduce((acc, se) => acc + convert(se.amount, se.currency, currency), 0);

                // Individual breakdown
                const individualBreakdown = MEMBERS.reduce((acc, m) => {
                  let paid = 0;
                  let share = 0;
                  tripSplitExpenses.forEach(se => {
                    const count = se.participants?.length || 0;
                    const disp = convert(se.amount, se.currency, currency);
                    if (se.payer === m) paid += disp;
                    if (count > 0 && se.participants.includes(m)) share += disp / count;
                  });
                  acc[m] = { paid, share };
                  return acc;
                }, {} as Record<string, { paid: number; share: number }>);

                return (
                  <div className="space-y-10">
                    <div className="grid grid-cols-2 gap-px bg-border border border-border overflow-hidden shadow-sm">
                      {MEMBERS.map(m => {
                        const balance = currentBalances[m];
                        return (
                          <div key={m+'balance'} className="bg-surface p-6 flex flex-col items-center">
                            <div className="text-xs font-bold uppercase tracking-[0.2em] text-zinc-400 mb-2">{m}</div>
                            <div className={cn("text-2xl font-black tracking-tighter", balance >= 0 ? "text-emerald-500" : "text-rose-500")}>
                              {balance >= 0 ? '+' : ''}{Math.round(balance).toLocaleString()}
                              <span className="text-[10px] ml-1 opacity-50">{currency}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Member Analysis */}
                    <div className="space-y-4">
                      <div className="flex items-center gap-4">
                        <div className="h-px flex-1 bg-border" />
                        <h4 className="text-[10px] font-black uppercase tracking-[0.3em] text-zinc-300">各成員支出明細 // {currency}</h4>
                        <div className="h-px flex-1 bg-border" />
                      </div>
                      
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {MEMBERS.map((m, idx) => {
                          const data = individualBreakdown[m];
                          const sharePercentage = totalGroupExpense > 0 ? (data.share / totalGroupExpense * 100).toFixed(0) : '0';
                          return (
                            <div key={m+'detail'} className="bg-surface border border-border p-4 shadow-sm space-y-3">
                              <div className="flex justify-between items-center">
                                <div className="flex items-center gap-2">
                                  <div className="w-2 h-2 rounded-full" style={{ backgroundColor: MEMBER_COLORS[idx] }} />
                                  <span className="text-xs font-black text-zinc-800 uppercase tracking-widest">{m}</span>
                                </div>
                                <span className="text-[9px] font-bold text-zinc-400">佔比 {sharePercentage}%</span>
                              </div>
                              
                              <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1">
                                  <span className="text-[9px] font-black text-zinc-400 uppercase tracking-tighter">總應付 (責任)</span>
                                  <div className="text-sm font-black text-zinc-700 font-mono">{format(data.share, currency)}</div>
                                </div>
                                <div className="space-y-1">
                                  <span className="text-[9px] font-black text-zinc-400 uppercase tracking-tighter">代墊金額 (金流)</span>
                                  <div className="text-sm font-black text-emerald-600 font-mono">{format(data.paid, currency)}</div>
                                </div>
                              </div>

                              <div className="h-1 w-full bg-zinc-50 overflow-hidden">
                                <motion.div 
                                  initial={{ width: 0 }}
                                  animate={{ width: `${sharePercentage}%` }}
                                  className="h-full"
                                  style={{ backgroundColor: MEMBER_COLORS[idx] }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Settlement Plan */}
                    {(settlements.length > 0 || totalGroupExpense > 0) && (
                      <div className="bg-zinc-50 border border-border p-8 space-y-6">
                        <div className="flex justify-between items-end">
                          <div className="space-y-1">
                            <h4 className="text-xs font-black uppercase tracking-[0.2em] text-zinc-400 border-l-2 border-primary pl-3">結算建議方案</h4>
                            <p className="text-[10px] font-bold text-zinc-300 tracking-wider">根據目前累計支出計算的最簡化還款路徑</p>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest block mb-1">團體總支出</span>
                            <span className="text-xl font-black font-mono text-zinc-800">{format(totalGroupExpense, currency)}</span>
                          </div>
                        </div>

                        <div className="space-y-3">
                          {settlements.length > 0 ? (
                            settlements.map((s, i) => (
                              <div key={i} className="flex items-center justify-between bg-white border border-border p-4 shadow-sm group">
                                <div className="flex items-center gap-4">
                                  <div className="flex flex-col items-center">
                                    <span className="text-[10px] font-black text-rose-500 uppercase tracking-widest mb-1">支付人</span>
                                    <div className="px-3 py-1 bg-rose-50 text-rose-600 text-xs font-black border border-rose-100 uppercase">{s.from}</div>
                                  </div>
                                  <ArrowRightLeft className="w-4 h-4 text-zinc-200 group-hover:text-primary transition-colors" />
                                  <div className="flex flex-col items-center">
                                    <span className="text-[10px] font-black text-emerald-500 uppercase tracking-widest mb-1">收款人</span>
                                    <div className="px-3 py-1 bg-emerald-50 text-emerald-600 text-xs font-black border border-emerald-100 uppercase">{s.to}</div>
                                  </div>
                                </div>
                                <div className="text-right">
                                  <span className="text-[10px] font-black text-zinc-300 uppercase tracking-widest block mb-1">應付金額</span>
                                  <div className="text-lg font-black font-mono text-zinc-800">{format(s.amount, currency)}</div>
                                </div>
                              </div>
                            ))
                          ) : (
                            <div className="text-center py-6 text-[10px] font-black uppercase tracking-widest text-zinc-300 bg-white border border-dashed border-border">暫時無需結算</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Transactions */}
              <div className="flex flex-col">
                <div className="text-[10px] font-bold text-zinc-400 tracking-wider mb-2">同日期項目可使用上下按鈕調整順序</div>
                <div className="space-y-px bg-border border border-border shadow-sm">
                  {sortedSplitExpenses.map((se, idx, arr) => {
                    const canMoveUp = idx > 0 && arr[idx - 1].date === se.date;
                    const canMoveDown = idx < arr.length - 1 && arr[idx + 1].date === se.date;
                    return (
                    <motion.div 
                      key={se.id} 
                      layout
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      className="bg-surface p-6 flex flex-col gap-4"
                    >
                      <div className="flex items-center gap-4">
                        <div className="flex flex-col gap-1 items-center justify-center border-r border-border/30 pr-4 mr-2">
                          <button 
                            onClick={() => moveSplitExpense(String(se.id), 'up')}
                            disabled={!canMoveUp}
                            title={canMoveUp ? '同日期內向上移動' : '僅可調整同日期內的順序'}
                            className="p-1 hover:text-emerald-600 text-zinc-400 disabled:opacity-10 transition-colors"
                          >
                            <ChevronUp className="w-5 h-5" />
                          </button>
                          <button 
                            onClick={() => moveSplitExpense(String(se.id), 'down')}
                            disabled={!canMoveDown}
                            title={canMoveDown ? '同日期內向下移動' : '僅可調整同日期內的順序'}
                            className="p-1 hover:text-emerald-600 text-zinc-400 disabled:opacity-10 transition-colors"
                          >
                            <ChevronDown className="w-5 h-5" />
                          </button>
                        </div>
                        <div className="flex-1">
                          <div className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-400 mb-1">{stripYear(se.date)} // 由 {se.payer} 付款</div>
                          <div className="text-xl font-black tracking-tight uppercase leading-none text-zinc-800">{se.name}</div>
                        </div>
                        <div className="text-right flex items-center gap-6">
                          <div className="text-2xl font-black text-zinc-800">{format(se.amount, se.currency)}</div>
                          <button 
                            onClick={async () => {
                              try {
                                await deleteDoc(doc(db, 'splitExpenses', String(se.id)));
                              } catch (error) {
                                handleFirestoreError(error, OperationType.DELETE, `splitExpenses/${se.id}`);
                              }
                            }} 
                            className="text-zinc-300 hover:text-rose-500"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2 pl-8">
                        {(se.participants || []).map(p => (
                          <span key={p} className="text-[10px] font-black uppercase tracking-widest px-2 py-0.5 border border-border text-zinc-400">
                            {p}
                          </span>
                        ))}
                      </div>
                    </motion.div>
                    );
                  })}
                </div>
              </div>

            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Analytics Modal */}
      <AnimatePresence>
        {showAnalytics && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowAnalytics(false)}
              className="absolute inset-0 bg-zinc-900/40 backdrop-blur-sm"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-lg bg-white border-2 border-zinc-800 shadow-2xl p-6 overflow-y-auto max-h-[80vh]"
            >
              <div className="flex justify-between items-start mb-8">
                <div className="space-y-1">
                  <h2 className="text-2xl font-black uppercase tracking-tighter text-zinc-800">消費分析</h2>
                  <p className="text-[10px] font-bold text-zinc-400 tracking-[0.2em] uppercase">{currentMemberName} // {currency}</p>
                </div>
                <button onClick={() => setShowAnalytics(false)} className="p-2 hover:bg-zinc-100 transition-colors">
                  <X className="w-6 h-6 text-zinc-400" />
                </button>
              </div>

                <div className="space-y-6">
                  <div className="text-xs font-black uppercase tracking-widest text-zinc-400 border-l-2 border-primary pl-2">各項類別佔比</div>
                  <div className="space-y-4">
                    {pieData.length > 0 ? (
                      pieData.map((item, idx) => {
                        const percentage = totalPieValue > 0 ? ((item.value / totalPieValue) * 100).toFixed(1) : '0.0';
                        return (
                          <div key={item.name} className="flex flex-col gap-2">
                            <div className="flex justify-between items-center">
                              <div className="flex items-center gap-3">
                                <div className="w-3 h-3" style={{ backgroundColor: CATEGORY_COLORS[idx % CATEGORY_COLORS.length] }} />
                                <span className="text-sm font-black text-zinc-800">{item.name}</span>
                              </div>
                              <div className="text-right flex items-baseline gap-2">
                                <span className="text-xs font-bold text-zinc-400">{percentage}%</span>
                                <span className="text-base font-black font-mono text-zinc-900">{format(item.value, currency)}</span>
                              </div>
                            </div>
                            <div className="h-1.5 w-full bg-zinc-100 overflow-hidden">
                              <motion.div 
                                initial={{ width: 0 }}
                                animate={{ width: `${percentage}%` }}
                                className="h-full"
                                style={{ backgroundColor: CATEGORY_COLORS[idx % CATEGORY_COLORS.length] }}
                              />
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="text-center py-20 text-xs font-black uppercase tracking-widest text-zinc-300">暫無數據</div>
                    )}
                  </div>
                </div>

              <button 
                onClick={() => setShowAnalytics(false)}
                className="w-full mt-12 bg-zinc-900 text-white py-4 text-xs font-black uppercase tracking-[0.2em] shadow-lg active:scale-95 transition-all"
              >
                關閉分析
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Gemini API Key Settings Modal (stored locally on this device only) */}
      <AnimatePresence>
        {showApiKeyModal && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowApiKeyModal(false)}
              className="absolute inset-0"
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 12 }}
              className="bg-white w-full max-w-md p-6 border-2 border-zinc-900 shadow-2xl relative z-10 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
                <div className="flex items-center gap-2 text-primary">
                  <Key className="w-5 h-5" />
                  <h3 className="font-black text-lg text-zinc-900 tracking-tight">Gemini AI 金鑰設定</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowApiKeyModal(false)}
                  className="p-1 text-zinc-400 hover:text-zinc-700"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {apiKeyNotice && (
                <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold leading-relaxed">
                  {apiKeyNotice}
                </div>
              )}

              <p className="text-xs text-zinc-600 font-medium leading-relaxed">
                在 GitHub Pages 靜態網頁使用「拍照掃發票」或「即時 AI 景點導覽」時，需填入你個人的 Gemini API Key。金鑰<b>只會儲存在這支手機的瀏覽器中</b>，不會上傳到 GitHub 或資料庫。
              </p>

              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-zinc-400 block">
                  Gemini API Key
                </label>
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="AIzaSy..."
                  autoComplete="off"
                  className="w-full px-3 py-2.5 text-sm font-mono border border-zinc-300 focus:outline-none focus:border-primary"
                />
              </div>

              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setStoredGeminiApiKey(apiKeyInput);
                    setHasLocalKey(Boolean(apiKeyInput.trim()));
                    setApiKeyNotice('');
                    setShowApiKeyModal(false);
                  }}
                  className="w-full bg-primary text-white py-3 text-xs font-black uppercase tracking-wider hover:opacity-90 transition-all shadow"
                >
                  儲存金鑰
                </button>
                {hasLocalKey && (
                  <button
                    type="button"
                    onClick={() => {
                      setStoredGeminiApiKey('');
                      setApiKeyInput('');
                      setHasLocalKey(false);
                      setApiKeyNotice('');
                    }}
                    className="w-full py-2 text-xs font-bold text-zinc-500 hover:text-rose-600 border border-zinc-200 hover:border-rose-200 transition-colors"
                  >
                    清除本機金鑰
                  </button>
                )}
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="w-full text-center text-xs font-semibold text-rose-500 hover:underline py-2"
                >
                  👉 前往 Google AI Studio 免費取得 Gemini API Key
                </a>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
};

WITH
    TUB_LAST AS (
        SELECT
            mst_bed_rwt_mbrwt_kode,
            tmb_status_pakai,
            tmb_lastupdate
        FROM (
                SELECT t.mst_bed_rwt_mbrwt_kode, t.tmb_status_pakai, t.tmb_lastupdate, ROW_NUMBER() OVER (
                        PARTITION BY
                            t.mst_bed_rwt_mbrwt_kode
                        ORDER BY t.tmb_lastupdate DESC NULLS LAST
                    ) rn
                FROM trans_update_bed t
            )
        WHERE
            rn = 1
    ),
    Q AS (
        SELECT
            MKR.MST_RUANG_MSR_KODE AS koderuang,
            RKLS.RKLS_NAMA AS namakelas,
            MR.MSR_NAMA AS namaruang,
            COUNT(MBR.MBRWT_KODE) AS kapasitas,
            COUNT(
                CASE
                    WHEN NVL (TUB.TMB_STATUS_PAKAI, 0) IN (0, 2)
                    AND MBR.REF_STATUS_INAKTIF_RSIN_KODE = '0'
                    AND NVL(MKR.MKRWT_GENDER, 'X') NOT IN('L', 'P') THEN 1
                END
            ) AS tersediapriawanita,
            COUNT(
                CASE
                    WHEN NVL (TUB.TMB_STATUS_PAKAI, 0) IN (0, 2)
                    AND MBR.REF_STATUS_INAKTIF_RSIN_KODE = '0'
                    AND MKR.MKRWT_GENDER = 'L' THEN 1
                END
            ) AS tersediapria,
            COUNT(
                CASE
                    WHEN NVL (TUB.TMB_STATUS_PAKAI, 0) IN (0, 2)
                    AND MBR.REF_STATUS_INAKTIF_RSIN_KODE = '0'
                    AND MKR.MKRWT_GENDER = 'P' THEN 1
                END
            ) AS tersediawanita,
            COUNT(
                CASE
                    WHEN NVL (TUB.TMB_STATUS_PAKAI, 0) IN (0, 2)
                    AND MBR.REF_STATUS_INAKTIF_RSIN_KODE = '0' THEN 1
                END
            ) AS tersedia,
            TO_CHAR (
                MAX(TUB.TMB_LASTUPDATE),
                'DD Mon YYYY HH24:MI',
                'NLS_DATE_LANGUAGE=ENGLISH'
            ) AS lastupdate,
            (
                (
                    CAST(
                        MAX(TUB.TMB_LASTUPDATE) AS DATE
                    ) - DATE '1970-01-01'
                ) * 86400 * 1000
            ) AS last_update,
            CASE
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020111', '020703', '021102') OR UPPER(RKLS.RKLS_NAMA) LIKE '%HCU%' THEN 'HCU'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020106', '020110', '020901') OR UPPER(RKLS.RKLS_NAMA) = 'KELAS ICU' THEN 'ICU'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020112', '020501', '021101') OR UPPER(RKLS.RKLS_NAMA) LIKE '%ICVCU%' OR UPPER(RKLS.RKLS_NAMA) LIKE '%ICCU%' THEN 'ICC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020109') AND UPPER(RKLS.RKLS_NAMA) LIKE '%NICU%' THEN 'NIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020109') AND UPPER(RKLS.RKLS_NAMA) LIKE '%PICU%' THEN 'PIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020109', '021003') THEN 'NIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('021001') THEN 'PIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020102', '020301', '021002') 
                     OR (MKR.MST_RUANG_MSR_KODE = '020306' AND MKR.REF_KELAS_RLKS_KODE = '85')
                     OR UPPER(MR.MSR_NAMA) LIKE '%ISOLASI%' THEN 'ISO'
                WHEN MKR.MST_RUANG_MSR_KODE = '020802' THEN 'SAL'
                ELSE NVL (MKRRA.MRRSAS_KODE_BPJS, 'NON')
            END AS kodekelas
        FROM
            MST_BED_RWT MBR
            JOIN MST_KAMAR_RAWAT MKR ON MKR.MKRWT_KODE = MBR.MST_KAMAR_RAWAT_MKRWT_KODE
            JOIN MST_RUANG MR ON MR.MSR_KODE = MKR.MST_RUANG_MSR_KODE
            LEFT JOIN REF_KELAS RKLS ON RKLS.RKLS_KODE = MKR.REF_KELAS_RLKS_KODE
            LEFT JOIN MAP_KELAS_RAWAT_RS_ASKES MKRRA ON MKRRA.REF_KELAS_RKLS_KODE = RKLS.RKLS_KODE
            LEFT JOIN TUB_LAST TUB ON TUB.MST_BED_RWT_MBRWT_KODE = MBR.MBRWT_KODE
        WHERE
            MBR.MBRWT_ISAKTIF = '1'
            AND MKR.MKRWT_ISAKTIF = '1'
            AND MR.MSR_ISAKTIF = '1'
        GROUP BY
            MKR.MST_RUANG_MSR_KODE,
            RKLS.RKLS_NAMA,
            MR.MSR_NAMA,
            MKR.REF_KELAS_RLKS_KODE,
            MKRRA.MRRSAS_KODE_BPJS,
            CASE
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020111', '020703', '021102') OR UPPER(RKLS.RKLS_NAMA) LIKE '%HCU%' THEN 'HCU'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020106', '020110', '020901') OR UPPER(RKLS.RKLS_NAMA) = 'KELAS ICU' THEN 'ICU'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020112', '020501', '021101') OR UPPER(RKLS.RKLS_NAMA) LIKE '%ICVCU%' OR UPPER(RKLS.RKLS_NAMA) LIKE '%ICCU%' THEN 'ICC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020109') AND UPPER(RKLS.RKLS_NAMA) LIKE '%NICU%' THEN 'NIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020109') AND UPPER(RKLS.RKLS_NAMA) LIKE '%PICU%' THEN 'PIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020109', '021003') THEN 'NIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('021001') THEN 'PIC'
                WHEN MKR.MST_RUANG_MSR_KODE IN ('020102', '020301', '021002') 
                     OR (MKR.MST_RUANG_MSR_KODE = '020306' AND MKR.REF_KELAS_RLKS_KODE = '85')
                     OR UPPER(MR.MSR_NAMA) LIKE '%ISOLASI%' THEN 'ISO'
                WHEN MKR.MST_RUANG_MSR_KODE = '020802' THEN 'SAL'
                ELSE NVL (MKRRA.MRRSAS_KODE_BPJS, 'NON')
            END
    )
SELECT
    ROW_NUMBER() OVER (
        ORDER BY namaruang
    ) AS rownumber,
    koderuang,
    namakelas,
    namaruang,
    kapasitas,
    tersediapriawanita,
    tersediapria,
    tersediawanita,
    tersedia,
    lastupdate,
    last_update,
    kodekelas
FROM Q
ORDER BY rownumber